(function () {
  "use strict";

  if (typeof THREE === "undefined") return;

  /* ===== Tunables (mutable at runtime) ===== */
  const cfg = {
    bands: 32,
    histW: 250,
    freqLo: 30,
    freqHi: 18000,
    nmRed: 780,
    nmViolet: 380,

    orbitSpeed: 0.15,
    orbitRadius: 20,
    orbitHeight: 5,
    chartSize: 16,
    peakHeight: 2.0,
    fov: 50,

    cameraAuto: 0,
    cameraHoldTime: 15,
    cameraLerpRate: 0.008,
    cameraLock: 0,
    cameraAngle: 0,

    smoothPasses: 20,
    fftSmooth: 0.99,
    decay: 0.10,
    avgRate: 0.003,
    peakDecay: 0.0005,
    floorFactor: 0.99,

    lineOpacity: 1.0,
    fillOpacity: 0.10,

    lineSpacing: 1.0,
    colorMix: 0,
    colorDecay: 0.03,
    colorBase: 0,
    invert: 0,
    bgBrightness: 0,
    palette: "", // comma-separated hex colors, bass to treble; empty = rainbow by frequency
    envelopeSteep: 1.0,

    // Set by themes, without a slider
    shape: "plane",        // plane, ring or sphere
    fillStyle: "curtain",  // curtain hangs from each line, sheet spans between them
    colorBy: "band",       // band, or height to run the palette from quiet to loud
    occlude: 0,            // 1 = nearer lines hide the ones behind
    grid: 0,               // join the lines every this many samples; 0 = off
    glow: 0,               // 1 = overlapping colors add up to brighter ones
    edgeFade: 0.08,        // share of the history that tapers off at each end
    pulse: 0,              // how much bass pushes the camera in
    sun: 0,                // 1 = striped sun on the horizon

    minDb: -80,
    maxDb: 0,

    audioDelay: 0.10,

    waveFlowStrength: 0,
    waveFlowFreq: 0.15,
    waveFlowSpeed: 0.1,

    flowPerBand: 50,
    flowSteps: 80,

    flowNoiseFreq: 0.04,
    flowNoiseSpeed: 0.025,
    flowOctaves: 2,

    flowStepSizeLo: 0.12,
    flowStepSizeHi: 0.20,
    flowStepSizeReact: 0.12,

    flowEdgeFade: 0.6,
    flowStartDrift: 0.8,

    flowStagger: 0.4,
    flowHistWindow: 1.0,
    flowHistFade: 0.08,
    flowHistBlend: 0.2,
    flowBandSpread: 0,
    flowSmooth: 3,
  };

  const baseCfg = { ...cfg };

  const FFT_SIZE = 4096;
  const BIN_COUNT = FFT_SIZE / 2;
  const STEPS_PER_SEC = 60; // rates in the settings are per step
  const MAX_PIXELS = 2600000; // keeps large and high-density screens smooth

  // The two ways of drawing; built-in themes are looks built on top of them
  const THEMES = ["wavestation", "perlinstation"];
  let currentTheme = 0;

  /* ===== Simplex 3D noise ===== */
  const GRAD3 = [
    [1,1,0],[-1,1,0],[1,-1,0],[-1,-1,0],
    [1,0,1],[-1,0,1],[1,0,-1],[-1,0,-1],
    [0,1,1],[0,-1,1],[0,1,-1],[0,-1,-1]
  ];
  const PERM = new Uint8Array(512);
  (function() {
    const p = [];
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [p[i], p[j]] = [p[j], p[i]];
    }
    for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
  })();

  function dot3(g, x, y, z) { return g[0]*x + g[1]*y + g[2]*z; }

  function simplex3(xin, yin, zin) {
    const F3 = 1/3, G3 = 1/6;
    const s = (xin + yin + zin) * F3;
    const i = Math.floor(xin + s), j = Math.floor(yin + s), k = Math.floor(zin + s);
    const t = (i + j + k) * G3;
    const X0 = i - t, Y0 = j - t, Z0 = k - t;
    const x0 = xin - X0, y0 = yin - Y0, z0 = zin - Z0;

    let i1, j1, k1, i2, j2, k2;
    if (x0 >= y0) {
      if (y0 >= z0) { i1=1;j1=0;k1=0;i2=1;j2=1;k2=0; }
      else if (x0 >= z0) { i1=1;j1=0;k1=0;i2=1;j2=0;k2=1; }
      else { i1=0;j1=0;k1=1;i2=1;j2=0;k2=1; }
    } else {
      if (y0 < z0) { i1=0;j1=0;k1=1;i2=0;j2=1;k2=1; }
      else if (x0 < z0) { i1=0;j1=1;k1=0;i2=0;j2=1;k2=1; }
      else { i1=0;j1=1;k1=0;i2=1;j2=1;k2=0; }
    }

    const x1=x0-i1+G3, y1=y0-j1+G3, z1=z0-k1+G3;
    const x2=x0-i2+2*G3, y2=y0-j2+2*G3, z2=z0-k2+2*G3;
    const x3=x0-1+3*G3, y3=y0-1+3*G3, z3=z0-1+3*G3;

    const ii=i&255, jj=j&255, kk=k&255;
    const gi0=PERM[ii+PERM[jj+PERM[kk]]]%12;
    const gi1=PERM[ii+i1+PERM[jj+j1+PERM[kk+k1]]]%12;
    const gi2=PERM[ii+i2+PERM[jj+j2+PERM[kk+k2]]]%12;
    const gi3=PERM[ii+1+PERM[jj+1+PERM[kk+1]]]%12;

    let n0=0, n1=0, n2=0, n3=0;
    let t0=0.6-x0*x0-y0*y0-z0*z0;
    if (t0>0) { t0*=t0; n0=t0*t0*dot3(GRAD3[gi0],x0,y0,z0); }
    let t1=0.6-x1*x1-y1*y1-z1*z1;
    if (t1>0) { t1*=t1; n1=t1*t1*dot3(GRAD3[gi1],x1,y1,z1); }
    let t2=0.6-x2*x2-y2*y2-z2*z2;
    if (t2>0) { t2*=t2; n2=t2*t2*dot3(GRAD3[gi2],x2,y2,z2); }
    let t3=0.6-x3*x3-y3*y3-z3*z3;
    if (t3>0) { t3*=t3; n3=t3*t3*dot3(GRAD3[gi3],x3,y3,z3); }
    return 32*(n0+n1+n2+n3);
  }

  /* Fractal Brownian Motion for richer noise */
  function fbm3(x, y, z, octaves) {
    let val = 0, amp = 1, freq = 1, max = 0;
    for (let o = 0; o < octaves; o++) {
      val += simplex3(x * freq, y * freq, z * freq) * amp;
      max += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return val / max;
  }

  /* ===== Helpers ===== */

  // Repeated 1-2-1 averaging, which approaches a Gaussian blur. Works in place on
  // `count` values, `stride` apart; the end values stay put.
  function smoothPasses(arr, start, stride, count, passes) {
    const end = start + (count - 1) * stride;
    for (let p = 0; p < passes; p++) {
      let prev = arr[start];
      for (let i = start + stride; i < end; i += stride) {
        const cur = arr[i];
        arr[i] = cur * 0.5 + (prev + arr[i + stride]) * 0.25;
        prev = cur;
      }
    }
  }

  function dynamicAttribute(vertices) {
    return new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage);
  }

  function makeGeometry(position, color, index) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", position);
    if (color) geo.setAttribute("color", color);
    geo.setIndex(index);
    return geo;
  }

  // Stands behind the far edge, facing a camera locked at 90 degrees
  function makeSun(half) {
    const sun = new THREE.Mesh(
      new THREE.CircleGeometry(half * 0.5, 64),
      new THREE.ShaderMaterial({
        side: THREE.DoubleSide,
        vertexShader: `varying vec2 vUv;
          void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `varying vec2 vUv;
          void main() {
            float gap = (0.82 - vUv.y) * 0.75;
            if (gap > 0.0 && fract(vUv.y * 14.0) < gap + 0.12) discard;
            gl_FragColor = vec4(mix(vec3(1.0, 0.13, 0.48), vec3(1.0, 0.82, 0.3), vUv.y), 1.0);
          }`,
      })
    );
    sun.position.set(-half * 1.9, half * 0.3, 0);
    sun.rotation.y = Math.PI / 2;
    return sun;
  }

  /* ===== Hz → nm → RGB ===== */
  function hzToNm(hz) {
    const t = Math.log(hz / cfg.freqLo) / Math.log(cfg.freqHi / cfg.freqLo);
    return cfg.nmRed - t * (cfg.nmRed - cfg.nmViolet);
  }

  function nmToRGB(nm) {
    let r, g, b;
    if      (nm < 380) { r = 0; g = 0; b = 0; }
    else if (nm < 440) { r = -(nm - 440) / 60; g = 0; b = 1; }
    else if (nm < 490) { r = 0; g = (nm - 440) / 50; b = 1; }
    else if (nm < 510) { r = 0; g = 1; b = -(nm - 510) / 20; }
    else if (nm < 580) { r = (nm - 510) / 70; g = 1; b = 0; }
    else if (nm < 645) { r = 1; g = -(nm - 645) / 65; b = 0; }
    else if (nm <= 780){ r = 1; g = 0; b = 0; }
    else               { r = 0; g = 0; b = 0; }
    let f;
    if      (nm >= 380 && nm < 420) f = 0.3 + 0.7 * (nm - 380) / 40;
    else if (nm <= 700)             f = 1.0;
    else if (nm <= 780)             f = 0.3 + 0.7 * (780 - nm) / 80;
    else                            f = 0;
    return [r * f, g * f, b * f];
  }

  function hzToRGB(hz) { return nmToRGB(hzToNm(hz)); }

  // t runs from 0 (bass, or quiet) to 1 (treble, or loud)
  function bandColorAt(t) {
    if (!cfg.palette) {
      return new THREE.Color(...hzToRGB(cfg.freqLo * Math.pow(cfg.freqHi / cfg.freqLo, t)));
    }
    const stops = cfg.palette.split(",");
    const pos = t * (stops.length - 1);
    const i = Math.min(Math.floor(pos), Math.max(0, stops.length - 2));
    const from = new THREE.Color(stops[i]);
    return stops.length > 1 ? from.lerp(new THREE.Color(stops[i + 1]), pos - i) : from;
  }

  /* ===== Visualizer ===== */

  class Visualizer {
    constructor(canvas) {
      this.canvas = canvas;
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
      this.bgColor = new THREE.Color(0, 0, 0);

      this.aspect = 1;
      this.camera = new THREE.PerspectiveCamera(cfg.fov, 1, 0.1, 200);
      this.scene = new THREE.Scene();

      this.audioCtx = null;
      this.analyser = null; // whichever source is on screen: radio or capture
      this.radioAnalyser = null;
      this.rawData = null;
      this.sampleRate = 44100;
      this.magnitude = new Float32Array(BIN_COUNT); // latest spectrum
      this.smoothed = new Float32Array(BIN_COUNT);  // the same, eased over time
      this.levels = new Float32Array(BIN_COUNT);    // 0-1 between min and max dB
      this.receiving = false;
      this.isPlaying = false; // the radio, not a capture

      this.objects = [];
      this.bass = 0;
      this.time = 0;
      this.pending = 0; // simulation steps owed
      this.lastTime = performance.now() / 1000;

      this.camCurrent = {
        height: cfg.orbitHeight,
        fov: cfg.fov,
        radius: cfg.orbitRadius,
        speed: cfg.orbitSpeed,
      };
      this.camTarget = { ...this.camCurrent };
      this.camHoldTimer = 0;
      this.camAngle = 0;

      this._resize();
      new ResizeObserver(() => this._resize()).observe(this.canvas.parentElement);
      this.rebuildCurrentTheme();
      this._loop();
    }

    _resize() {
      const p = this.canvas.parentElement;
      const w = p.clientWidth;
      const h = p.clientHeight;
      if (!w || !h) return;
      this.aspect = w / h;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2, Math.sqrt(MAX_PIXELS / (w * h))));
      this.renderer.setSize(w, h);
      this.camera.aspect = this.aspect;
    }

    _buildBandMap(sr) {
      this.sampleRate = sr;
      const hzPerBin = sr / FFT_SIZE;
      const edge = (i) =>
        Math.min(BIN_COUNT - 2, (cfg.freqLo * Math.pow(cfg.freqHi / cfg.freqLo, i / cfg.bands)) / hzPerBin);
      this.bandRange = Array.from({ length: cfg.bands }, (_, i) => [edge(i), edge(i + 1)]);
      this.usedBins = Math.min(BIN_COUNT, Math.ceil(edge(cfg.bands)) + 2);
    }

    /* ---- audio ---- */

    connectAudio(el) {
      if (this.radioAnalyser) {
        // Starting a capture quiets the radio; playing a station brings it back
        this.radioAnalyser.connect(this.delayNode);
        return;
      }
      try {
        if (!this.audioCtx)
          this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        this._buildBandMap(this.audioCtx.sampleRate);
        const src = this.audioCtx.createMediaElementSource(el);
        const analyser = this.audioCtx.createAnalyser();
        analyser.fftSize = FFT_SIZE;
        analyser.smoothingTimeConstant = 0;
        src.connect(analyser);
        this.delayNode = this.audioCtx.createDelay(1.0);
        this.delayNode.delayTime.value = cfg.audioDelay;
        analyser.connect(this.delayNode);
        const output = this.audioCtx.createGain();
        output.gain.value = el.volume;
        this.delayNode.connect(output);
        output.connect(this.audioCtx.destination);
        this.radioAnalyser = analyser;
        if (!this._isCapture) this._showAnalyser(analyser);
        window.__wsOutput = output;
        window.__wsRadioAnalyser = analyser;
        window.__wsApplyVolume();
      } catch (e) {
        console.warn("Visualizer: connect failed", e);
      }
    }

    _showAnalyser(analyser) {
      this.analyser = analyser;
      this.rawData = new Float32Array(BIN_COUNT);
      this.resetLevels();
    }

    resumeCtx() {
      if (this.audioCtx && this.audioCtx.state === "suspended")
        this.audioCtx.resume();
    }

    connectStream(stream) {
      try {
        if (!this.audioCtx)
          this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        this._buildBandMap(this.audioCtx.sampleRate);

        if (this.radioAnalyser) {
          try { this.radioAnalyser.disconnect(this.delayNode); } catch {}
        }

        this._captureAnalyser = this.audioCtx.createAnalyser();
        this._captureAnalyser.fftSize = FFT_SIZE;
        this._captureAnalyser.smoothingTimeConstant = 0;

        const gain = this.audioCtx.createGain();
        gain.gain.value = 2.0;

        this._streamSource = this.audioCtx.createMediaStreamSource(stream);
        this._streamSource.connect(gain);
        gain.connect(this._captureAnalyser);
        this._captureGain = gain;

        this._showAnalyser(this._captureAnalyser);
        this._captureStream = stream;
        this._isCapture = true;
        this.resumeCtx();

        stream.getAudioTracks().forEach(t => {
          t.addEventListener("ended", () => this.disconnectStream());
        });
      } catch (e) {
        console.warn("Visualizer: stream connect failed", e);
      }
    }

    disconnectStream() {
      if (this._streamSource) {
        try { this._streamSource.disconnect(); } catch {}
        this._streamSource = null;
      }
      if (this._captureGain) {
        try { this._captureGain.disconnect(); } catch {}
        this._captureGain = null;
      }
      if (this._captureAnalyser) {
        this._captureAnalyser = null;
      }
      if (this._captureStream) {
        this._captureStream.getTracks().forEach(t => t.stop());
        this._captureStream = null;
      }

      this._isCapture = false;
      this._showAnalyser(this.radioAnalyser);
      if (this.radioAnalyser) this.radioAnalyser.connect(this.delayNode);
    }

    /* ---- frequency ---- */

    // Reads the spectrum once per drawn frame. Smoothing happens in
    // _updateHistory at a fixed rate, so the analyser's own is turned off.
    _readSpectrum() {
      if (this.analyser && (this._isCapture || this.isPlaying)) {
        if (this.delayNode && this.delayNode.delayTime.value !== cfg.audioDelay)
          this.delayNode.delayTime.value = cfg.audioDelay;
        this.analyser.getFloatFrequencyData(this.rawData);
        const toLinear = Math.LN10 / 20;
        for (let i = 0; i < BIN_COUNT; i++) this.magnitude[i] = Math.exp(this.rawData[i] * toLinear);
        this.receiving = true;
      } else if (this.receiving) {
        this.magnitude.fill(0);
        this.receiving = false;
      }
    }

    // Forget the last station's loudness so a quieter one isn't dwarfed by it
    resetLevels() {
      this.age = 0;
    }

    /* ---- history ---- */

    // One simulation step. Always runs STEPS_PER_SEC times a second, so motion
    // looks the same on 60 Hz and 144 Hz screens.
    _updateHistory() {
      const { smoothed, levels, magnitude } = this;
      // While young, use a running mean so levels settle quickly
      const warmup = this.age / (this.age + 1);
      this.age++;

      const keep = this.receiving ? Math.min(cfg.fftSmooth, warmup) : 0.92;
      const minDb = this._isCapture ? Math.min(cfg.minDb, -90) : cfg.minDb;
      const dbScale = 1 / Math.max(1, cfg.maxDb - minDb);
      const toDb = 20 / Math.LN10;
      for (let i = 0; i < this.usedBins; i++) {
        smoothed[i] = magnitude[i] + (smoothed[i] - magnitude[i]) * keep;
        const level = (Math.log(smoothed[i] + 1e-12) * toDb - minDb) * dbScale;
        levels[i] = level < 0 ? 0 : level > 1 ? 1 : level;
      }

      const avgRate = Math.max(cfg.avgRate, 1 - warmup);
      const peakDecay = this.age < STEPS_PER_SEC * 2 ? Math.max(cfg.peakDecay, 0.02) : cfg.peakDecay;

      for (let b = 0; b < this.activeBands; b++) {
        const raw = this._bandLevel(b);

        this.bandAvg[b] += (raw - this.bandAvg[b]) * avgRate;
        if (raw > this.bandPeak[b]) this.bandPeak[b] = raw;
        else this.bandPeak[b] += (raw - this.bandPeak[b]) * peakDecay;

        // Leave headroom at first, or every early sound counts as the loudest yet
        if (this.age < STEPS_PER_SEC) this.bandPeak[b] = Math.max(this.bandPeak[b], raw + 0.08);

        const floor = this.bandAvg[b] * cfg.floorFactor;
        const range = Math.max(this.bandPeak[b] - floor, 0.03);
        const norm = Math.min(1, Math.max(0, (raw - floor) / range));

        // Rise fast, fall at the decay rate, and settle on the level itself
        const follow = (value, release) =>
          value + (norm - value) * (norm > value ? 0.4 : release);
        this.bandDisplay[b] = follow(this.bandDisplay[b], 1 - cfg.decay);
        this.bandColorAmp[b] = follow(this.bandColorAmp[b], cfg.colorDecay);

        this.history[b * this.histW + this.writeCol] = this.bandDisplay[b];
      }
      this.writeCol = (this.writeCol + 1) % this.histW;

      const bassBands = Math.max(1, this.activeBands >> 2);
      let bass = 0;
      for (let b = 0; b < bassBands; b++) bass += this.bandDisplay[b];
      this.bass += (bass / bassBands - this.bass) * 0.2;
    }

    // Bass bands are narrower than one FFT bin, so read between bins there;
    // wider bands average the bins they cover, counting partial ones.
    _bandLevel(b) {
      const { levels } = this;
      const [lo, hi] = this.bandRange[b];
      if (hi - lo < 1) {
        const mid = (lo + hi) / 2;
        const i = Math.floor(mid);
        return levels[i] + (levels[i + 1] - levels[i]) * (mid - i);
      }
      let sum = 0;
      const first = Math.round(lo);
      const last = Math.round(hi);
      for (let i = first; i <= last; i++) {
        sum += levels[i] * Math.max(0, Math.min(hi, i + 0.5) - Math.max(lo, i - 0.5));
      }
      return sum / (hi - lo);
    }

    // Unrolls each band's history oldest to newest, faded at both ends and smoothed
    _smoothHistory(fadeLen) {
      const cols = this.histW;
      const out = this.smoothHist;
      for (let b = 0; b < this.activeBands; b++) {
        const start = b * cols;
        for (let i = 0; i < cols; i++) {
          let v = this.history[start + ((this.writeCol + i) % cols)];
          const edge = Math.min(i, cols - 1 - i);
          if (edge < fadeLen) {
            const f = edge / fadeLen;
            v *= f * f * (3 - 2 * f);
          }
          out[start + i] = v;
        }
        smoothPasses(out, start, 1, cols, cfg.smoothPasses);
      }
    }

    /* ---- scene management ---- */

    rebuildCurrentTheme() {
      this._clearScene();
      if (cfg.bands !== this.activeBands || cfg.histW !== this.histW) {
        this._allocBands();
        this._buildBandMap(this.sampleRate);
      }
      if (THEMES[currentTheme] === "wavestation") this._buildSurface();
      else this._buildFlow();
    }

    _allocBands() {
      const bands = (this.activeBands = cfg.bands);
      const cols = (this.histW = cfg.histW);
      this.history = new Float32Array(bands * cols);
      this.smoothHist = new Float32Array(bands * cols);
      this.bandAvg = new Float32Array(bands);
      this.bandPeak = new Float32Array(bands);
      this.bandDisplay = new Float32Array(bands);
      this.bandColorAmp = new Float32Array(bands);
      this.writeCol = 0;
      this.age = 0;
    }

    _clearScene() {
      this.objects.forEach((obj) => {
        this.scene.remove(obj);
        obj.geometry.dispose();
        obj.material.dispose();
      });
      this.objects = [];
      this.surface = null;
      this.flow = null;
    }

    _add(obj, renderOrder) {
      obj.frustumCulled = false; // vertices move every frame
      obj.renderOrder = renderOrder;
      this.scene.add(obj);
      this.objects.push(obj);
      return obj;
    }

    _fillMaterial() {
      return new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: true, opacity: cfg.fillOpacity,
        side: THREE.DoubleSide, depthWrite: false,
        blending: cfg.glow ? THREE.AdditiveBlending : THREE.NormalBlending,
      });
    }

    _lineMaterial() {
      return new THREE.LineBasicMaterial({
        vertexColors: true, transparent: true, opacity: cfg.lineOpacity, depthWrite: false,
        blending: cfg.glow ? THREE.AdditiveBlending : THREE.NormalBlending,
      });
    }

    // A band's color, faded toward the base color while it's quiet
    _bandTint(b, out) {
      const base = cfg.colorBase > 0.5 ? 0 : 1;
      const blend = 1 - (1 - this.bandColorAmp[b]) * cfg.colorMix;
      const c = this.bandColors[b];
      out[0] = base + (c.r - base) * blend;
      out[1] = base + (c.g - base) * blend;
      out[2] = base + (c.b - base) * blend;
    }

    /* ======== Surface: one line per band, drawn along its history ======== */
    /* Every vertex has a resting point and a direction that sound pushes it in,
       so a new shape only needs those two. */

    _buildSurface() {
      const cols = this.histW;
      const bands = this.activeBands;
      const sphere = cfg.shape === "sphere";
      // A sphere has bass at the equator and mirrors up to treble at both poles
      const rows = sphere ? bands * 2 - 1 : bands;
      const rowBand = Array.from({ length: rows }, (_, r) => (sphere ? Math.abs(r - (bands - 1)) : r));
      const count = rows * cols;
      const rest = new Float32Array(count * 3);
      const push = new Float32Array(count * 3);
      const half = cfg.chartSize / 2;

      for (let r = 0; r < rows; r++) {
        const t = rows > 1 ? r / (rows - 1) : 0.5;
        for (let i = 0; i < cols; i++) {
          const k = (r * cols + i) * 3;
          const u = i / (cols - 1);
          const turn = u * Math.PI * 2;
          if (sphere) {
            const lat = Math.PI * (0.04 + 0.92 * t);
            push[k] = Math.sin(lat) * Math.cos(turn);
            push[k + 1] = Math.cos(lat);
            push[k + 2] = Math.sin(lat) * Math.sin(turn);
            for (let a = 0; a < 3; a++) {
              rest[k + a] = push[k + a] * half * 0.55;
              push[k + a] *= 0.25 + 0.75 * Math.sin(lat); // calmer where the lines bunch up
            }
          } else if (cfg.shape === "ring") {
            const radius = half * (0.25 + 0.75 * t * cfg.lineSpacing);
            rest[k] = Math.cos(turn) * radius;
            rest[k + 2] = Math.sin(turn) * radius;
            push[k + 1] = 1;
          } else {
            rest[k] = (u - 0.5) * cfg.chartSize;
            rest[k + 2] = (t - 0.5) * cfg.chartSize * cfg.lineSpacing;
            push[k + 1] = 1;
          }
        }
      }

      const position = dynamicAttribute(count);
      const color = dynamicAttribute(count);

      const lineIndex = [];
      for (let r = 0; r < rows; r++) {
        for (let i = 0; i < cols - 1; i++) lineIndex.push(r * cols + i, r * cols + i + 1);
        if (cfg.grid && r < rows - 1) {
          for (let i = 0; i < cols; i += cfg.grid) lineIndex.push(r * cols + i, (r + 1) * cols + i);
        }
      }
      const lines = this._add(
        new THREE.LineSegments(makeGeometry(position, color, lineIndex), this._lineMaterial()), 2);

      // The fill either hangs from each line like a curtain or spans between lines
      const sheet = cfg.fillStyle === "sheet";
      const fillPosition = sheet ? position : dynamicAttribute(count * 2);
      const fillColor = sheet ? color : dynamicAttribute(count * 2);
      const fillIndex = [];
      const quad = (a, b, c, d) => fillIndex.push(a, b, c, b, d, c);
      for (let r = 0; r < (sheet ? rows - 1 : rows); r++) {
        for (let i = 0; i < cols - 1; i++) {
          const v = r * cols + i;
          if (sheet) quad(v, v + cols, v + 1, v + cols + 1);
          else quad(v * 2, v * 2 + 1, v * 2 + 2, v * 2 + 3);
        }
      }
      const fill = this._add(
        new THREE.Mesh(makeGeometry(fillPosition, fillColor, fillIndex), this._fillMaterial()), 1);

      // Painted in the background color, this hides whatever is behind it
      let mask = null;
      if (cfg.occlude) {
        mask = this._add(new THREE.Mesh(
          makeGeometry(fillPosition, null, fillIndex),
          new THREE.MeshBasicMaterial({
            side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
          })), 0);
      }

      if (cfg.sun) this._add(makeSun(half), 0);

      this.surface = { rows, rowBand, rest, push, position, color, fillPosition, fillColor, sheet, lines, fill, mask };
      this.bandColors = Array.from({ length: bands }, (_, b) => bandColorAt(bands > 1 ? b / (bands - 1) : 0.5));
      this.heightColors = Array.from({ length: 64 }, (_, i) => bandColorAt(i / 63));
    }

    _updateSurface() {
      const s = this.surface;
      const cols = this.histW;
      this._smoothHistory(Math.max(1, Math.floor(cols * cfg.edgeFade)));

      const pos = s.position.array;
      const col = s.color.array;
      const fillPos = s.fillPosition.array;
      const fillCol = s.fillColor.array;
      const byHeight = cfg.colorBy === "height";
      const tint = [0, 0, 0];
      const flow = cfg.waveFlowStrength;
      const freq = cfg.waveFlowFreq;
      const flowT = this.time * cfg.waveFlowSpeed;

      for (let r = 0; r < s.rows; r++) {
        const band = s.rowBand[r];
        this._bandTint(band, tint);
        for (let i = 0; i < cols; i++) {
          const v = r * cols + i;
          const k = v * 3;
          const amp = Math.max(0, this.smoothHist[band * cols + i]);
          const h = amp * cfg.peakHeight;

          let bx = s.rest[k];
          const by = s.rest[k + 1];
          let bz = s.rest[k + 2];
          if (flow > 0) {
            const nx = bx * freq;
            const nz = bz * freq;
            bx += simplex3(nx, nz, flowT) * flow;
            bz += simplex3(nx + 100, nz + 100, flowT) * flow;
          }
          pos[k] = bx + s.push[k] * h;
          pos[k + 1] = by + s.push[k + 1] * h;
          pos[k + 2] = bz + s.push[k + 2] * h;

          if (byHeight) {
            const c = this.heightColors[Math.min(63, Math.floor(amp * 64))];
            col[k] = c.r; col[k + 1] = c.g; col[k + 2] = c.b;
          } else {
            col[k] = tint[0]; col[k + 1] = tint[1]; col[k + 2] = tint[2];
          }

          if (!s.sheet) {
            const f = v * 6;
            for (let a = 0; a < 3; a++) {
              fillPos[f + a] = pos[k + a];
              fillCol[f + a] = fillCol[f + 3 + a] = col[k + a];
            }
            fillPos[f + 3] = bx; fillPos[f + 4] = by; fillPos[f + 5] = bz;
          }
        }
      }

      s.position.needsUpdate = s.color.needsUpdate = true;
      s.fillPosition.needsUpdate = s.fillColor.needsUpdate = true;
      s.lines.material.opacity = cfg.lineOpacity;
      s.fill.material.opacity = cfg.fillOpacity;
      if (s.mask) s.mask.material.color.setRGB(cfg.bgBrightness, cfg.bgBrightness, cfg.bgBrightness);
    }

    /* ======== Flow: many streamlines per band through a noise field ======== */
    /* All lines share one geometry, and all fills another, so the whole scene is
       two draw calls however many lines there are. */

    _buildFlow() {
      const bands = this.activeBands;
      const perBand = cfg.flowPerBand;
      const steps = cfg.flowSteps;
      const lineCount = bands * perBand;
      const half = cfg.chartSize / 2;
      const zSpan = cfg.chartSize * cfg.lineSpacing;

      const streams = [];
      const lineIndex = [];
      const fillIndex = [];
      for (let b = 0; b < bands; b++) {
        const bandT = bands > 1 ? b / (bands - 1) : 0.5;
        const ordered = (bandT - 0.5) * zSpan;
        const scattered = simplex3(b * 7.3, 0.5, 0) * 0.5 * zSpan;
        const baseZ = ordered + (scattered - ordered) * cfg.flowBandSpread;
        for (let l = 0; l < perBand; l++) {
          const seed = b * 31.7 + l * 3.1;
          streams.push({
            band: b, bandT, seed, lag: l / perBand,
            x: simplex3(seed, 0, 0) * half * 1.4,
            z: baseZ + simplex3(0, seed, 0) * (zSpan / bands) * 0.6,
          });
          const first = (streams.length - 1) * steps;
          for (let i = 0; i < steps - 1; i++) {
            const v = first + i;
            lineIndex.push(v, v + 1);
            fillIndex.push(v * 2, v * 2 + 1, v * 2 + 2, v * 2 + 1, v * 2 + 3, v * 2 + 2);
          }
        }
      }

      const position = dynamicAttribute(lineCount * steps);
      const color = dynamicAttribute(lineCount * steps);
      const fillPosition = dynamicAttribute(lineCount * steps * 2);
      const fillColor = dynamicAttribute(lineCount * steps * 2);
      const fill = this._add(
        new THREE.Mesh(makeGeometry(fillPosition, fillColor, fillIndex), this._fillMaterial()), 1);
      const lines = this._add(
        new THREE.LineSegments(makeGeometry(position, color, lineIndex), this._lineMaterial()), 2);

      this.flow = { streams, steps, position, color, fillPosition, fillColor, fill, lines, field: null };
      this.bandColors = Array.from({ length: bands }, (_, b) => bandColorAt(bands > 1 ? b / (bands - 1) : 0.5));
    }

    // The noise varies slowly across the plane, so compute it on a grid and read
    // between grid points instead of evaluating it at every vertex.
    _updateField(t) {
      const f = this.flow;
      const octaves = Math.round(cfg.flowOctaves);
      const extent = (cfg.chartSize / 2) * 1.4 + cfg.flowStartDrift;
      const cell = Math.min(0.6, 0.3 / (cfg.flowNoiseFreq * 2 ** (octaves - 1)));
      const size = Math.max(16, Math.min(96, Math.ceil((extent * 2) / cell) + 1));
      if (!f.field || f.field.size !== size) f.field = { size, data: new Float32Array(size * size * 3) };
      f.field.extent = extent;
      f.field.scale = (size - 1) / (extent * 2);

      const { data } = f.field;
      for (let gz = 0, k = 0; gz < size; gz++) {
        const z = (gz / f.field.scale - extent) * cfg.flowNoiseFreq;
        for (let gx = 0; gx < size; gx++, k += 3) {
          const x = (gx / f.field.scale - extent) * cfg.flowNoiseFreq;
          const angle = fbm3(x, z, t, octaves) * Math.PI * 2;
          data[k] = Math.cos(angle);
          data[k + 1] = Math.sin(angle);
          data[k + 2] = (fbm3(x + 200, z + 200, t, 2) + 1) * 0.5;
        }
      }
    }

    _updateFlow() {
      const f = this.flow;
      const { streams, steps } = f;
      const cols = this.histW;
      const half = cfg.chartSize / 2;
      const t = this.time * cfg.flowNoiseSpeed;
      this._smoothHistory(Math.max(1, Math.min(40, Math.floor(cols * cfg.flowHistFade))));
      this._updateField(t);

      const { size, data, extent, scale } = f.field;
      const maxCell = size - 1.001;
      const pos = f.position.array;
      const col = f.color.array;
      const fillPos = f.fillPosition.array;
      const fillCol = f.fillColor.array;
      const maxLag = Math.floor(cols * cfg.flowStagger);
      const window = Math.max(1, Math.floor(cols * cfg.flowHistWindow));
      const fadeStart = cfg.flowEdgeFade;
      const fadeScale = 1 / Math.max(0.01, 1 - fadeStart);
      const ySmooth = Math.round(cfg.flowSmooth);
      const tint = [0, 0, 0];

      const envelope = new Float32Array(steps);
      for (let i = 0; i < steps; i++) {
        envelope[i] = Math.pow(Math.max(0, Math.sin((i / (steps - 1)) * Math.PI)), cfg.envelopeSteep);
      }

      for (let n = 0; n < streams.length; n++) {
        const d = streams[n];
        const amp = this.bandDisplay[d.band];
        const stepSize = cfg.flowStepSizeLo + (cfg.flowStepSizeHi - cfg.flowStepSizeLo) * d.bandT
          + amp * cfg.flowStepSizeReact;
        // Each line reads a window of history ending a little further in the past
        const newest = cols - 1 - Math.floor(d.lag * maxLag);
        const oldest = newest - window + 1;
        const first = n * steps;

        let x = d.x + simplex3(d.seed, t * 0.15, 0) * cfg.flowStartDrift;
        let z = d.z + simplex3(0, d.seed, t * 0.15) * cfg.flowStartDrift * 0.5;

        for (let i = 0; i < steps; i++) {
          const gx = Math.max(0, Math.min(maxCell, (x + extent) * scale));
          const gz = Math.max(0, Math.min(maxCell, (z + extent) * scale));
          const ix = gx | 0;
          const iz = gz | 0;
          const fx = gx - ix;
          const fz = gz - iz;
          const a = (iz * size + ix) * 3;
          const b = a + size * 3;
          const w00 = (1 - fx) * (1 - fz), w10 = fx * (1 - fz), w01 = (1 - fx) * fz, w11 = fx * fz;
          const dx = data[a] * w00 + data[a + 3] * w10 + data[b] * w01 + data[b + 3] * w11;
          const dz = data[a + 1] * w00 + data[a + 4] * w10 + data[b + 1] * w01 + data[b + 4] * w11;
          const lift = data[a + 2] * w00 + data[a + 5] * w10 + data[b + 2] * w01 + data[b + 5] * w11;

          const h = oldest + Math.floor((i * window) / steps);
          const past = h >= 0 ? this.smoothHist[d.band * cols + h] : 0;
          const k = (first + i) * 3;
          pos[k] = x;
          pos[k + 1] = (amp * lift * (1 - cfg.flowHistBlend) + past * cfg.flowHistBlend)
            * cfg.peakHeight * envelope[i];
          pos[k + 2] = z;
          x += dx * stepSize;
          z += dz * stepSize;
        }

        smoothPasses(pos, first * 3 + 1, 3, steps, ySmooth);

        this._bandTint(d.band, tint);
        for (let i = 0; i < steps; i++) {
          const k = (first + i) * 3;
          const q = k * 2;
          const edge = Math.max(Math.abs(pos[k]), Math.abs(pos[k + 2])) / half;
          const fade = edge < fadeStart ? 1 : Math.max(0, 1 - (edge - fadeStart) * fadeScale);
          for (let c = 0; c < 3; c++) {
            col[k + c] = tint[c] * fade;
            fillCol[q + c] = tint[c] * fade * envelope[i]; // the bottom edge stays black
            fillPos[q + c] = fillPos[q + 3 + c] = pos[k + c];
          }
          fillPos[q + 4] = 0;
        }
      }

      f.position.needsUpdate = f.color.needsUpdate = true;
      f.fillPosition.needsUpdate = f.fillColor.needsUpdate = true;
      f.lines.material.opacity = cfg.lineOpacity;
      f.fill.material.opacity = cfg.fillOpacity;
    }

    /* ---- camera orbit ---- */

    _pickCamTarget() {
      const rr = (lo, hi) => lo + Math.random() * (hi - lo);
      this.camTarget = {
        height: rr(cfg.orbitHeight * 0.4, cfg.orbitHeight * 2.5),
        fov:    rr(cfg.fov * 0.75, cfg.fov * 1.4),
        radius: rr(cfg.orbitRadius * 0.7, cfg.orbitRadius * 1.3),
        speed:  rr(cfg.orbitSpeed * 0.5, cfg.orbitSpeed * 1.5),
      };
    }

    _updateCamera(dt) {
      const cam = this.camCurrent;
      if (cfg.cameraAuto > 0.5 && cfg.cameraLock <= 0.5) {
        this.camHoldTimer -= dt;
        if (this.camHoldTimer <= 0) {
          this._pickCamTarget();
          this.camHoldTimer = cfg.cameraHoldTime;
        }
        const lr = 1 - Math.pow(1 - cfg.cameraLerpRate, dt * 60);
        for (const key in cam) cam[key] += (this.camTarget[key] - cam[key]) * lr;
      } else {
        cam.height = cfg.orbitHeight;
        cam.fov = cfg.fov;
        cam.radius = cfg.orbitRadius;
        cam.speed = cfg.orbitSpeed;
        this.camHoldTimer = 0; // pick a viewpoint as soon as auto is turned on
      }

      // Accumulate the angle, so changing the speed doesn't jump the camera
      if (cfg.cameraLock > 0.5) this.camAngle = cfg.cameraAngle * Math.PI / 180;
      else this.camAngle += cam.speed * dt;

      this.camera.position.set(
        Math.sin(this.camAngle) * cam.radius,
        cam.height,
        Math.cos(this.camAngle) * cam.radius
      );
      this.camera.fov = cam.fov;
      // Field of view is vertical, so widen the picture to match the canvas:
      // fill wide screens, and keep the sides in frame on tall ones
      let fit = this.aspect > 2 ? Math.min(this.aspect / 2, 1.5) : Math.min(this.aspect / 1.4, 1);
      if (cfg.sun) fit = Math.max(fit, 1); // a landscape should run off the sides
      this.camera.zoom = fit * (1 + cfg.pulse * this.bass);
      this.camera.updateProjectionMatrix();
      this.camera.lookAt(0, 0.3, 0);
    }

    /* ---- loop ---- */

    _loop() {
      requestAnimationFrame(() => this._loop());
      const now = performance.now() / 1000;
      const dt = Math.min(now - this.lastTime, 0.1);
      this.lastTime = now;
      this.time += dt;

      this._readSpectrum();
      this.pending += dt * STEPS_PER_SEC;
      for (; this.pending >= 1; this.pending--) this._updateHistory();

      if (this.surface) this._updateSurface();
      else if (this.flow) this._updateFlow();

      this._updateCamera(dt);

      const bgV = cfg.bgBrightness;
      this.renderer.setClearColor(this.bgColor.setRGB(bgV, bgV, bgV), 1);

      const inverted = cfg.invert > 0.5;
      this.canvas.style.filter = inverted ? "invert(1)" : "";
      this.canvas.parentElement.classList.toggle("inverted", inverted);

      this.renderer.render(this.scene, this.camera);
    }
  }

  /* ===== Bootstrap ===== */
  const canvas = document.getElementById("visualizer-canvas");
  if (!canvas) return;

  const viz = new Visualizer(canvas);

  window.__vizCfg = cfg;
  window.__vizRebuild = () => viz.rebuildCurrentTheme();

  /* ===== Theme visibility ===== */

  function updateThemeSettings() {
    const isWave = THEMES[currentTheme] === "wavestation";
    document.querySelectorAll(".theme-perlin").forEach(el => el.style.display = isWave ? "none" : "block");
    document.querySelectorAll(".theme-wave").forEach(el => el.style.display = isWave ? "block" : "none");
  }

  updateThemeSettings();

  /* ===== Settings wiring ===== */

  const settingsBtn = document.getElementById("settings-btn");
  const settingsPanel = document.getElementById("viz-settings");
  const settingsClose = document.getElementById("settings-close");
  const fullscreenBtn = document.getElementById("fullscreen-btn");
  const vizSection = document.getElementById("visualizer-section");

  if (settingsBtn && settingsPanel) {
    settingsBtn.addEventListener("click", () => settingsPanel.classList.toggle("hidden"));
    settingsClose.addEventListener("click", () => settingsPanel.classList.add("hidden"));
  }

  if (fullscreenBtn && vizSection) {
    fullscreenBtn.addEventListener("click", () => {
      if (!document.fullscreenElement) {
        vizSection.requestFullscreen().catch(() => {});
        vizSection.classList.add("fullscreen");
      } else {
        document.exitFullscreen();
        vizSection.classList.remove("fullscreen");
      }
    });
    let fsIdleTimer = null;
    const FS_IDLE_MS = 10000;

    function resetFsIdle() {
      vizSection.classList.remove("fs-idle");
      clearTimeout(fsIdleTimer);
      if (document.fullscreenElement) {
        fsIdleTimer = setTimeout(() => vizSection.classList.add("fs-idle"), FS_IDLE_MS);
      }
    }

    vizSection.addEventListener("mousemove", resetFsIdle);
    vizSection.addEventListener("mousedown", resetFsIdle);

    document.addEventListener("fullscreenchange", () => {
      if (!document.fullscreenElement) {
        vizSection.classList.remove("fullscreen", "fs-idle");
        clearTimeout(fsIdleTimer);
      } else {
        resetFsIdle();
      }
    });
  }

  /* ===== System audio capture ===== */

  const captureBtn = document.getElementById("capture-btn");
  let capturing = false;

  if (captureBtn && !(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)) {
    captureBtn.style.display = "none";
  }

  if (captureBtn) {
    captureBtn.addEventListener("click", async () => {
      if (capturing) {
        viz.disconnectStream();
        capturing = false;
        captureBtn.classList.remove("capturing");
        captureBtn.title = "Capture System Audio";
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          audio: true,
          video: true,
        });

        stream.getVideoTracks().forEach(t => t.stop());

        const audioTracks = stream.getAudioTracks();
        if (!audioTracks.length) {
          stream.getTracks().forEach(t => t.stop());
          console.warn("No audio track — did you check 'Share audio'?");
          return;
        }

        viz.connectStream(stream);
        capturing = true;
        captureBtn.classList.add("capturing");
        captureBtn.title = "Stop Capture";

        audioTracks.forEach(t => {
          t.addEventListener("ended", () => {
            capturing = false;
            captureBtn.classList.remove("capturing");
            captureBtn.title = "Capture System Audio";
          });
        });
      } catch (e) {
        if (e.name !== "NotAllowedError") console.warn("Capture failed:", e);
      }
    });
  }

  const sliders = {
    "s-orbit-radius": { key: "orbitRadius" },
    "s-orbit-height": { key: "orbitHeight" },
    "s-orbit-speed":  { key: "orbitSpeed" },
    "s-fov":          { key: "fov" },
    "s-camera-hold-time":  { key: "cameraHoldTime" },
    "s-camera-lerp-rate":  { key: "cameraLerpRate" },
    "s-camera-angle":      { key: "cameraAngle" },
    "s-bands":        { key: "bands", rebuild: true },
    "s-peak-height":  { key: "peakHeight" },
    "s-chart-size":   { key: "chartSize", rebuild: true },
    "s-hist-w":       { key: "histW", rebuild: true },
    "s-smooth-passes":{ key: "smoothPasses" },
    "s-fft-smooth":   { key: "fftSmooth" },
    "s-decay":        { key: "decay" },
    "s-avg-rate":     { key: "avgRate" },
    "s-peak-decay":   { key: "peakDecay" },
    "s-floor-factor": { key: "floorFactor" },
    "s-line-opacity": { key: "lineOpacity" },
    "s-fill-opacity": { key: "fillOpacity" },
    "s-line-spacing": { key: "lineSpacing", rebuild: true },
    "s-color-mix":    { key: "colorMix" },
    "s-color-decay":  { key: "colorDecay" },
    "s-color-base":   { key: "colorBase" },
    "s-bg-brightness":{ key: "bgBrightness" },
    "s-envelope-steep":{ key: "envelopeSteep" },
    "s-min-db":       { key: "minDb" },
    "s-max-db":       { key: "maxDb" },
    "s-audio-delay":  { key: "audioDelay" },
    "s-wave-flow-strength": { key: "waveFlowStrength" },
    "s-wave-flow-freq":     { key: "waveFlowFreq" },
    "s-wave-flow-speed":    { key: "waveFlowSpeed" },
    "s-flow-per-band":  { key: "flowPerBand", rebuild: true },
    "s-flow-steps":     { key: "flowSteps", rebuild: true },
    "s-flow-noise-freq":{ key: "flowNoiseFreq" },
    "s-flow-noise-speed":{ key: "flowNoiseSpeed" },
    "s-flow-octaves":   { key: "flowOctaves" },
    "s-flow-edge-fade": { key: "flowEdgeFade" },
    "s-flow-start-drift":{ key: "flowStartDrift" },
    "s-flow-step-size-lo":    { key: "flowStepSizeLo" },
    "s-flow-step-size-hi":    { key: "flowStepSizeHi" },
    "s-flow-step-size-react": { key: "flowStepSizeReact" },
    "s-flow-band-spread":     { key: "flowBandSpread", rebuild: true },
    "s-flow-smooth":          { key: "flowSmooth" },
    "s-flow-stagger":         { key: "flowStagger" },
    "s-flow-hist-window":     { key: "flowHistWindow" },
    "s-flow-hist-fade":       { key: "flowHistFade" },
    "s-flow-hist-blend":      { key: "flowHistBlend" },
  };

  let rebuildTimer = null;

  Object.entries(sliders).forEach(([id, { key, rebuild }]) => {
    const slider = document.getElementById(id);
    const valEl = document.getElementById("sv-" + id.slice(2));
    if (!slider) return;

    slider.addEventListener("input", () => {
      const v = parseFloat(slider.value);
      cfg[key] = v;
      if (valEl) {
        if (key === "audioDelay") valEl.textContent = Math.round(v * 1000) + "ms";
        else if (key === "cameraAngle") valEl.textContent = Math.round(v) + "\u00b0";
        else if (key === "cameraHoldTime") valEl.textContent = Math.round(v) + "s";
        else valEl.textContent = v % 1 === 0 ? v : v.toFixed(v < 0.01 ? 4 : v < 1 ? 2 : 1);
      }

      if (rebuild) {
        clearTimeout(rebuildTimer);
        rebuildTimer = setTimeout(() => viz.rebuildCurrentTheme(), 150);
      }
    });
  });

  /* ===== Built-in themes ===== */

  // Settings left out fall back to the defaults at the top of this file
  const BUILT_IN_THEMES = [
    {
      name: "WaveStation", mode: "wavestation",
      settings: {
        orbitRadius: 20, orbitHeight: 5, orbitSpeed: 0.15, fov: 50,
        cameraAuto: 0, cameraHoldTime: 15, cameraLerpRate: 0.008, cameraLock: 0, cameraAngle: 0,
        bands: 32, peakHeight: 2.0, chartSize: 16, histW: 250,
        smoothPasses: 20, fftSmooth: 0.99,
        decay: 0.10, avgRate: 0.003, peakDecay: 0.0005, floorFactor: 0.99,
        lineSpacing: 1.0, lineOpacity: 1.0, fillOpacity: 0.10,
        colorMix: 0, colorDecay: 0.03, colorBase: 0,
        bgBrightness: 0,
        waveFlowStrength: 0, waveFlowFreq: 0.15, waveFlowSpeed: 0.1,
        audioDelay: 0.10, minDb: -80, maxDb: 0,
      },
    },
    {
      name: "PerlinStation", mode: "perlinstation",
      settings: {
        orbitRadius: 25, orbitHeight: 16, orbitSpeed: 0.10, fov: 50,
        cameraAuto: 0, cameraHoldTime: 15, cameraLerpRate: 0.008, cameraLock: 0, cameraAngle: 0,
        bands: 48, peakHeight: 3, chartSize: 16, histW: 200,
        smoothPasses: 20, fftSmooth: 0.75,
        decay: 0.60, avgRate: 0.05, peakDecay: 0.0005, floorFactor: 0.90,
        lineSpacing: 1.0, lineOpacity: 0.20, fillOpacity: 0.15,
        colorMix: 0.70, colorDecay: 0.20, colorBase: 0,
        bgBrightness: 0, envelopeSteep: 1.0,
        audioDelay: 0.10, minDb: -80, maxDb: 0,
        flowPerBand: 20, flowSteps: 30, flowNoiseFreq: 0.03, flowNoiseSpeed: 0.10,
        flowOctaves: 2, flowEdgeFade: 0.20, flowStartDrift: 0.8,
        flowStepSizeLo: 0.02, flowStepSizeHi: 0.03, flowStepSizeReact: 0.50,
        flowStagger: 0.10, flowHistWindow: 0.10, flowHistFade: 0.30, flowHistBlend: 0.10, flowBandSpread: 0, flowSmooth: 3,
      },
    },
    {
      name: "Pulsar", mode: "wavestation", // stacked white lines hiding each other, seen head-on
      settings: {
        palette: "#ffffff", occlude: 1, edgeFade: 0.38,
        cameraLock: 1, cameraAngle: 0, orbitRadius: 22, orbitHeight: 15, fov: 36,
        bands: 48, histW: 220, chartSize: 15, lineSpacing: 1.05, peakHeight: 2.7,
        smoothPasses: 4, fftSmooth: 0.8, decay: 0.5, fillOpacity: 0,
      },
    },
    {
      name: "Ocean", mode: "wavestation", // a rolling sheet of water that foams at the crests
      settings: {
        palette: "#02182b,#04507a,#0a9fb5,#d8fff6", colorBy: "height", fillStyle: "sheet", occlude: 1,
        orbitRadius: 19, orbitHeight: 7, orbitSpeed: 0.04, chartSize: 22,
        bands: 40, peakHeight: 2.6, smoothPasses: 16, fftSmooth: 0.93, decay: 0.9,
        lineOpacity: 0.75, fillOpacity: 0.4,
        waveFlowStrength: 1.4, waveFlowFreq: 0.12, waveFlowSpeed: 0.2,
      },
    },
    {
      name: "Ember", mode: "wavestation", // a ring of fire
      settings: {
        palette: "#3a0500,#c21807,#ff6a00,#ffd166,#fff6d8", colorBy: "height", shape: "ring", glow: 1,
        orbitRadius: 17, orbitHeight: 8, orbitSpeed: 0.12, pulse: 0.12,
        bands: 28, histW: 300, chartSize: 17, peakHeight: 4.5,
        smoothPasses: 3, fftSmooth: 0.75, decay: 0.7, lineOpacity: 0.65, fillOpacity: 0.055,
        waveFlowStrength: 0.45, waveFlowFreq: 0.35, waveFlowSpeed: 0.5,
      },
    },
    {
      name: "Synthwave", mode: "wavestation", // neon wireframe hills running to a striped sun
      settings: {
        palette: "#ff2a9d,#b14cff,#05d9e8,#b14cff,#ff2a9d", fillStyle: "sheet", occlude: 1, grid: 6, sun: 1,
        cameraLock: 1, cameraAngle: 90, orbitRadius: 13, orbitHeight: 3.2, fov: 62,
        bands: 30, histW: 180, chartSize: 20, lineSpacing: 1.6, peakHeight: 2.6, edgeFade: 0.14,
        smoothPasses: 5, fftSmooth: 0.85, decay: 0.8, fillOpacity: 0.12,
      },
    },
    {
      name: "Aurora", mode: "perlinstation", // tall glowing curtains
      settings: {
        palette: "#00ff9c,#1fd6c1,#3b8cff,#b14cff", glow: 1,
        orbitRadius: 20, orbitHeight: 4, orbitSpeed: 0.04,
        bands: 24, peakHeight: 7, histW: 200, smoothPasses: 20,
        fftSmooth: 0.9, decay: 0.92, avgRate: 0.01, floorFactor: 0.85,
        lineOpacity: 0.1, fillOpacity: 0.035, chartSize: 22,
        flowPerBand: 12, flowSteps: 60, flowNoiseFreq: 0.045, flowNoiseSpeed: 0.06,
        flowEdgeFade: 0.35, flowStepSizeLo: 0.14, flowStepSizeHi: 0.2, flowStepSizeReact: 0.1,
        flowHistWindow: 0.4, flowHistBlend: 0.45, flowHistFade: 0.05, flowSmooth: 4, envelopeSteep: 1.8,
      },
    },
    {
      name: "Nova", mode: "wavestation", // a star that flares with the music
      settings: {
        palette: "#ffd27a,#ff5e8a,#7a5cff,#38d6ff", shape: "sphere", fillStyle: "sheet", occlude: 1,
        orbitRadius: 21, orbitHeight: 7, orbitSpeed: 0.18, pulse: 0.15,
        bands: 22, histW: 260, chartSize: 17, peakHeight: 3, grid: 5,
        smoothPasses: 6, fftSmooth: 0.85, decay: 0.75, lineOpacity: 0.8, fillOpacity: 0.3,
      },
    },
    {
      name: "Paper", mode: "wavestation", // ink contours on white, via the negative filter
      settings: {
        palette: "#ffffff", invert: 1, shape: "ring", occlude: 1,
        orbitHeight: 15, orbitRadius: 16, orbitSpeed: 0.05,
        bands: 40, histW: 320, chartSize: 18, peakHeight: 1.8,
        smoothPasses: 8, fftSmooth: 0.88, decay: 0.7, lineOpacity: 0.85, fillOpacity: 0.03,
      },
    },
  ];
  let activeTheme = 0; // index into BUILT_IN_THEMES, or -1 while a saved preset is loaded

  function formatSetting(key, v) {
    if (key === "audioDelay") return Math.round(v * 1000) + "ms";
    if (key === "cameraAngle") return Math.round(v) + "\u00b0";
    if (key === "cameraHoldTime") return Math.round(v) + "s";
    return v % 1 === 0 ? v : v.toFixed(v < 0.01 ? 4 : v < 1 ? 2 : 1);
  }

  const checkboxes = {
    "s-color-base": "colorBase",
    "s-invert": "invert",
    "s-camera-auto": "cameraAuto",
    "s-camera-lock": "cameraLock",
  };

  function syncControls() {
    Object.entries(sliders).forEach(([id, { key }]) => {
      const slider = document.getElementById(id);
      const valEl = document.getElementById("sv-" + id.slice(2));
      if (!slider) return;
      slider.value = cfg[key];
      if (valEl) valEl.textContent = formatSetting(key, cfg[key]);
    });
    Object.entries(checkboxes).forEach(([id, key]) => {
      const el = document.getElementById(id);
      if (el) el.checked = cfg[key] > 0.5;
    });
    updateCamUI();
  }

  // Start from the defaults so nothing leaks in from the previous look
  function applyLook(mode, settings) {
    currentTheme = Math.max(0, THEMES.indexOf(mode));
    Object.assign(cfg, baseCfg, settings);
    syncControls();
    updateThemeSettings();
    viz.rebuildCurrentTheme();
  }

  const themeBtn = document.getElementById("theme-btn");
  const themeList = document.getElementById("theme-list");
  const themeToast = document.getElementById("theme-toast");
  let toastTimer = null;

  function markActiveTheme() {
    if (themeBtn) {
      themeBtn.title = activeTheme < 0 ? "Switch Theme" : "Theme: " + BUILT_IN_THEMES[activeTheme].name;
    }
    if (!themeList) return;
    [...themeList.children].forEach((chip, i) => {
      chip.classList.toggle("active", i === activeTheme);
      chip.setAttribute("aria-pressed", String(i === activeTheme));
    });
  }

  function applyTheme(index) {
    const theme = BUILT_IN_THEMES[index];
    activeTheme = index;
    applyLook(theme.mode, theme.settings);
    markActiveTheme();
  }

  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      applyTheme((activeTheme + 1) % BUILT_IN_THEMES.length);
      if (!themeToast) return;
      themeToast.textContent = BUILT_IN_THEMES[activeTheme].name;
      themeToast.classList.add("show");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => themeToast.classList.remove("show"), 1500);
    });
  }

  if (themeList) {
    BUILT_IN_THEMES.forEach((theme, i) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "theme-chip";
      chip.textContent = theme.name;
      chip.addEventListener("click", () => applyTheme(i));
      themeList.appendChild(chip);
    });
  }
  markActiveTheme();

  /* ===== Preset system ===== */

  const PRESET_STORAGE_KEY = "ws_presets";

  function getPresets() {
    try { return JSON.parse(localStorage.getItem(PRESET_STORAGE_KEY)) || {}; }
    catch { return {}; }
  }

  function savePreset(name) {
    const presets = getPresets();
    const snap = {};
    Object.keys(cfg).forEach(k => snap[k] = cfg[k]);
    snap._theme = THEMES[currentTheme];
    presets[name] = snap;
    localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
    renderPresetList();
  }

  function loadPreset(name) {
    const presets = getPresets();
    const snap = presets[name];
    if (!snap) return;

    const { _theme, ...settings } = snap;
    activeTheme = -1;
    applyLook(_theme || THEMES[currentTheme], settings);
    markActiveTheme();
  }

  function deletePreset(name) {
    const presets = getPresets();
    delete presets[name];
    localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
    renderPresetList();
  }

  function renderPresetList() {
    const list = document.getElementById("preset-list");
    if (!list) return;
    list.innerHTML = "";
    const presets = getPresets();
    Object.keys(presets).sort().forEach(name => {
      const row = document.createElement("div");
      row.className = "preset-row";

      const label = document.createElement("span");
      label.className = "preset-name";
      label.textContent = name;
      label.addEventListener("click", () => loadPreset(name));

      const del = document.createElement("button");
      del.className = "preset-del";
      del.textContent = "\u00d7";
      del.title = "Delete preset";
      del.addEventListener("click", (e) => { e.stopPropagation(); deletePreset(name); });

      row.appendChild(label);
      row.appendChild(del);
      list.appendChild(row);
    });
  }

  const presetSaveBtn = document.getElementById("preset-save");
  const presetNameInput = document.getElementById("preset-name");
  if (presetSaveBtn && presetNameInput) {
    presetSaveBtn.addEventListener("click", () => {
      const name = presetNameInput.value.trim();
      if (!name) return;
      savePreset(name);
      presetNameInput.value = "";
    });
    presetNameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { presetSaveBtn.click(); e.preventDefault(); }
    });
  }

  renderPresetList();

  const colorBaseCheck = document.getElementById("s-color-base");
  if (colorBaseCheck) {
    colorBaseCheck.addEventListener("change", () => {
      cfg.colorBase = colorBaseCheck.checked ? 1 : 0;
    });
  }

  const invertCheck = document.getElementById("s-invert");
  if (invertCheck) {
    invertCheck.addEventListener("change", () => {
      cfg.invert = invertCheck.checked ? 1 : 0;
    });
  }

  const camAutoCheck = document.getElementById("s-camera-auto");
  const camAutoSettings = document.getElementById("cam-auto-settings");
  const camLockCheck = document.getElementById("s-camera-lock");
  const camLockSettings = document.getElementById("cam-lock-settings");

  function updateCamUI() {
    if (camAutoSettings) camAutoSettings.style.display = cfg.cameraAuto > 0.5 ? "block" : "none";
    if (camLockSettings) camLockSettings.style.display = cfg.cameraLock > 0.5 ? "block" : "none";
  }

  if (camAutoCheck) {
    camAutoCheck.addEventListener("change", () => {
      cfg.cameraAuto = camAutoCheck.checked ? 1 : 0;
      if (camAutoCheck.checked && camLockCheck) {
        cfg.cameraLock = 0;
        camLockCheck.checked = false;
      }
      updateCamUI();
    });
  }

  if (camLockCheck) {
    camLockCheck.addEventListener("change", () => {
      cfg.cameraLock = camLockCheck.checked ? 1 : 0;
      if (camLockCheck.checked && camAutoCheck) {
        cfg.cameraAuto = 0;
        camAutoCheck.checked = false;
      }
      updateCamUI();
    });
  }

  /* ===== Randomize ===== */

  const randomizeBtn = document.getElementById("randomize-btn");
  if (randomizeBtn) {
    randomizeBtn.addEventListener("click", () => {
      const rr = (lo, hi, step) => {
        const steps = Math.round((hi - lo) / step);
        return lo + Math.round(Math.random() * steps) * step;
      };

      Object.entries(sliders).forEach(([id, { key, rebuild }]) => {
        const slider = document.getElementById(id);
        if (!slider) return;
        const lo = parseFloat(slider.min);
        const hi = parseFloat(slider.max);
        const step = parseFloat(slider.step) || 1;
        const v = rr(lo, hi, step);
        cfg[key] = v;
        slider.value = v;
        const valEl = document.getElementById("sv-" + id.slice(2));
        if (valEl) {
          if (key === "audioDelay") valEl.textContent = Math.round(v * 1000) + "ms";
          else if (key === "cameraAngle") valEl.textContent = Math.round(v) + "\u00b0";
          else if (key === "cameraHoldTime") valEl.textContent = Math.round(v) + "s";
          else valEl.textContent = v % 1 === 0 ? v : v.toFixed(v < 0.01 ? 4 : v < 1 ? 2 : 1);
        }
      });

      cfg.colorBase = Math.random() > 0.5 ? 1 : 0;
      if (colorBaseCheck) colorBaseCheck.checked = cfg.colorBase > 0.5;

      cfg.invert = Math.random() > 0.7 ? 1 : 0;
      if (invertCheck) invertCheck.checked = cfg.invert > 0.5;

      cfg.cameraAuto = Math.random() > 0.5 ? 1 : 0;
      if (camAutoCheck) camAutoCheck.checked = cfg.cameraAuto > 0.5;
      cfg.cameraLock = 0;
      if (camLockCheck) camLockCheck.checked = false;
      updateCamUI();

      viz.rebuildCurrentTheme();
    });
  }

  applyTheme(0);

  /* ===== Audio hook ===== */

  function hookAudio() {
    const audio = window.__wsAudio;
    if (!audio) {
      requestAnimationFrame(hookAudio);
      return;
    }
    audio.addEventListener("play", () => {
      viz.connectAudio(audio);
      viz.resumeCtx();
      viz.isPlaying = true;
      if (!viz._isCapture) viz.resetLevels();
    });
    audio.addEventListener("pause", () => {
      viz.isPlaying = false;
    });
    if (!audio.paused) {
      viz.connectAudio(audio);
      viz.resumeCtx();
      viz.isPlaying = true;
    }
  }
  hookAudio();
})();
