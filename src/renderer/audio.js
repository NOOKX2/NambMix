export const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

/** 2x2 channel matrix: out = [[ll, rl], [lr, rr]] applied to a stereo signal. */
class Matrix {
  constructor(ctx) {
    this.in = ctx.createChannelSplitter(2);
    this.out = ctx.createChannelMerger(2);
    this.g = [];
    for (let i = 0; i < 2; i++) {
      for (let o = 0; o < 2; o++) {
        const g = ctx.createGain();
        this.in.connect(g, i);
        g.connect(this.out, 0, o);
        this.g.push(g);
      }
    }
    this.ctx = ctx;
    this.set(1, 0, 0, 1);
  }

  /** ll: L->L, lr: L->R, rl: R->L, rr: R->R */
  set(ll, lr, rl, rr) {
    const t = this.ctx.currentTime;
    [ll, lr, rl, rr].forEach((v, i) => this.g[i].gain.setTargetAtTime(v, t, 0.02));
  }
}

function tanhCurve(fn, n = 2048) {
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = fn(x);
  }
  return curve;
}

function makeImpulse(ctx, seconds = 2.4, decay = 3.2) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      // Low-passed noise with exponential decay gives a warm room tail.
      lp = lp * 0.55 + (Math.random() * 2 - 1) * 0.45;
      d[i] = lp * Math.pow(1 - t, decay);
    }
  }
  return buf;
}

function peakLevel(analyser, buf) {
  analyser.getFloatTimeDomainData(buf);
  let p = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > p) p = a;
  }
  return p;
}

const dbToLin = (db) => Math.pow(10, db / 20);

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.n = null;
    this.source = null;
    this.stream = null;
    this.fileEl = null;
    this.fileSource = null;
    this.busAEl = null;
    this.busBEl = null;
    this.inputMode = 'none';
  }

  get running() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  get sampleRate() {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  get bufferSize() {
    if (!this.ctx) return 0;
    const lat = this.ctx.baseLatency || 0.005;
    return Math.round(lat * this.ctx.sampleRate);
  }

  async init() {
    if (this.ctx) return;
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const n = {};
    const biq = (type, freq, q = 0.7071) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      f.gain.value = 0;
      return f;
    };
    const gain = (v = 1) => {
      const g = ctx.createGain();
      g.gain.value = v;
      return g;
    };
    const chain = (...nodes) => {
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i].out || nodes[i];
        const b = nodes[i + 1].in || nodes[i + 1];
        a.connect(b);
      }
    };

    // Input stage: forced to stereo so mono sources feed both channels.
    n.input = gain(1);
    n.input.channelCount = 2;
    n.input.channelCountMode = 'explicit';
    n.input.channelInterpretation = 'speakers';
    n.inMatrix = new Matrix(ctx);

    // Channel-strip EQ
    n.bass = biq('lowshelf', 110);
    n.mid = biq('peaking', 1000, 0.7);
    n.high = biq('highshelf', 6000);

    // Speech clarity
    n.spHP = biq('highpass', 10);
    n.spMud = biq('peaking', 280, 1);
    n.spPres = biq('peaking', 2800, 1);

    // 10-band graphic EQ
    n.eq = EQ_FREQS.map((f) => biq('peaking', f, 1.3));

    // HyperBass: low shelf plus generated harmonics of the sub band.
    n.hbShelf = biq('lowshelf', 75);
    n.hbLP = biq('lowpass', 110);
    n.hbShaper = ctx.createWaveShaper();
    n.hbShaper.curve = tanhCurve((x) => Math.tanh(x * 4) * 0.25 - x * 0.6);
    n.hbShaper.oversample = '2x';
    n.hbHP = biq('highpass', 60);
    n.hbHarm = gain(0);
    n.hbSum = gain(1);

    // Fidelity: high shelf plus harmonic exciter on the top end.
    n.fidShelf = biq('highshelf', 5500);
    n.fidHP = biq('highpass', 3200);
    n.fidShaper = ctx.createWaveShaper();
    n.fidShaper.curve = tanhCurve((x) => Math.tanh(x * 3) / 3);
    n.fidShaper.oversample = '4x';
    n.fidEx = gain(0);
    n.fidSum = gain(1);

    // 3D Surround: mid/side width plus a delayed side echo.
    n.width = new Matrix(ctx);
    n.surSplit = ctx.createChannelSplitter(2);
    n.sideL = gain(0.5);
    n.sideR = gain(-0.5);
    n.side = gain(1);
    n.side.channelCount = 1;
    n.side.channelCountMode = 'explicit';
    n.sideDelay = ctx.createDelay(0.1);
    n.sideDelay.delayTime.value = 0.012;
    n.sideEcho = gain(0);
    n.sideEchoInv = gain(-1);
    n.sideMerge = ctx.createChannelMerger(2);
    n.surSum = gain(1);

    // Headphones crossfeed
    n.hpSplit = ctx.createChannelSplitter(2);
    n.hpMerge = ctx.createChannelMerger(2);
    n.hpDirL = gain(1);
    n.hpDirR = gain(1);
    n.hpLPL = biq('lowpass', 700);
    n.hpLPR = biq('lowpass', 700);
    n.hpXL = gain(0);
    n.hpXR = gain(0);

    // Ambience
    n.revHP = biq('highpass', 200);
    n.reverb = ctx.createConvolver();
    n.reverb.buffer = makeImpulse(ctx);
    n.revWet = gain(0);
    n.revSum = gain(1);

    // Dynamic boost
    n.comp = ctx.createDynamicsCompressor();
    n.compMakeup = gain(1);

    n.master = gain(1);
    n.analyser = ctx.createAnalyser();
    n.analyser.fftSize = 4096;
    n.analyser.smoothingTimeConstant = 0.6;

    // Output buses
    const makeBus = () => {
      const bus = { gain: gain(1), mono: new Matrix(ctx), lim: ctx.createDynamicsCompressor(), send: gain(1) };
      bus.lim.threshold.value = -1;
      bus.lim.knee.value = 0;
      bus.lim.ratio.value = 20;
      bus.lim.attack.value = 0.001;
      bus.lim.release.value = 0.12;
      bus.split = ctx.createChannelSplitter(2);
      bus.anL = ctx.createAnalyser();
      bus.anR = ctx.createAnalyser();
      bus.anL.fftSize = bus.anR.fftSize = 1024;
      chain(n.master, bus.gain, bus.mono, bus.lim, bus.send);
      bus.send.connect(bus.split);
      bus.split.connect(bus.anL, 0);
      bus.split.connect(bus.anR, 1);
      return bus;
    };

    // Wiring
    chain(n.input, n.inMatrix, n.bass, n.mid, n.high, n.spHP, n.spMud, n.spPres, ...n.eq, n.hbShelf, n.hbSum);
    chain(n.hbShelf, n.hbLP, n.hbShaper, n.hbHP, n.hbHarm, n.hbSum);
    chain(n.hbSum, n.fidShelf, n.fidSum);
    chain(n.fidShelf, n.fidHP, n.fidShaper, n.fidEx, n.fidSum);

    chain(n.fidSum, n.width, n.surSum);
    n.fidSum.connect(n.surSplit);
    n.surSplit.connect(n.sideL, 0);
    n.surSplit.connect(n.sideR, 1);
    n.sideL.connect(n.side);
    n.sideR.connect(n.side);
    chain(n.side, n.sideDelay, n.sideEcho);
    n.sideEcho.connect(n.sideMerge, 0, 0);
    n.sideEcho.connect(n.sideEchoInv);
    n.sideEchoInv.connect(n.sideMerge, 0, 1);
    n.sideMerge.connect(n.surSum);

    n.surSum.connect(n.hpSplit);
    n.hpSplit.connect(n.hpDirL, 0);
    n.hpSplit.connect(n.hpDirR, 1);
    n.hpSplit.connect(n.hpLPR, 1);
    n.hpSplit.connect(n.hpLPL, 0);
    n.hpDirL.connect(n.hpMerge, 0, 0);
    n.hpDirR.connect(n.hpMerge, 0, 1);
    chain(n.hpLPR, n.hpXR);
    chain(n.hpLPL, n.hpXL);
    n.hpXR.connect(n.hpMerge, 0, 0);
    n.hpXL.connect(n.hpMerge, 0, 1);

    n.hpMerge.connect(n.revSum);
    chain(n.hpMerge, n.revHP, n.reverb, n.revWet, n.revSum);
    chain(n.revSum, n.comp, n.compMakeup, n.master, n.analyser);

    // Input meters
    n.inSplit = ctx.createChannelSplitter(2);
    n.inAnL = ctx.createAnalyser();
    n.inAnR = ctx.createAnalyser();
    n.inAnL.fftSize = n.inAnR.fftSize = 1024;
    n.inMatrix.out.connect(n.inSplit);
    n.inSplit.connect(n.inAnL, 0);
    n.inSplit.connect(n.inAnR, 1);

    n.busA = makeBus();
    n.busB = makeBus();
    // Route both A1 and A2 through identical MediaStreamDestination + Audio element paths
    // so they share the same Chromium output buffer latency and start in sync.
    n.delayA = ctx.createDelay(1.0);
    n.delayB = ctx.createDelay(1.0);
    n.streamDestA = ctx.createMediaStreamDestination();
    n.streamDestB = ctx.createMediaStreamDestination();
    n.busA.send.connect(n.delayA);
    n.delayA.connect(n.streamDestA);
    n.busB.send.connect(n.delayB);
    n.delayB.connect(n.streamDestB);

    this.busAEl = new Audio();
    this.busAEl.srcObject = n.streamDestA.stream;
    this.busBEl = new Audio();
    this.busBEl.srcObject = n.streamDestB.stream;

    this.n = n;
    this.meterBuf = new Float32Array(1024);
    this.freqBuf = new Float32Array(n.analyser.frequencyBinCount);
    await ctx.resume();
  }

  // ---------- Inputs ----------

  stopInput() {
    if (this.source) {
      try { this.source.disconnect(); } catch { /* already disconnected */ }
    }
    if (this.inputMode === 'system' && this.bridge) this.bridge.stopTap();
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.fileEl) this.fileEl.pause();
    this.source = null;
    this.stream = null;
    this.inputMode = 'none';
  }

  async useSystemAudio(bridge) {
    await this.init();
    this.stopInput();
    this.bridge = bridge;
    if (!this.tapNode) {
      await this.ctx.audioWorklet.addModule('pcm-player.js');
      this.tapNode = new AudioWorkletNode(this.ctx, 'pcm-player', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      bridge.onTapData((bytes) => {
        if (this.inputMode !== 'system') return;
        const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
        this.tapNode.port.postMessage(pcm, [pcm.buffer]);
      });
    }
    this.tapNode.port.postMessage({ type: 'reset' });
    this.tapNode.connect(this.n.input);
    this.source = this.tapNode;
    this.inputMode = 'system';
    bridge.startTap();
  }

  setTapRate(rate) {
    if (this.tapNode) this.tapNode.port.postMessage({ type: 'rate', rate });
  }

  async useDevice(deviceId) {
    await this.init();
    this.stopInput();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
        sampleRate: { ideal: this.ctx.sampleRate },
        latency: { ideal: 0.01 },
      },
    });
    this.stream = stream;
    this.source = this.ctx.createMediaStreamSource(stream);
    this.source.connect(this.n.input);
    this.inputMode = 'device';
  }

  async useFile(file) {
    await this.init();
    this.stopInput();
    if (!this.fileEl) {
      this.fileEl = new Audio();
      this.fileEl.loop = true;
      this.fileSource = this.ctx.createMediaElementSource(this.fileEl);
    }
    if (this.fileEl.src) URL.revokeObjectURL(this.fileEl.src);
    this.fileEl.src = URL.createObjectURL(file);
    this.fileSource.connect(this.n.input);
    this.source = this.fileSource;
    this.inputMode = 'file';
    await this.fileEl.play();
  }

  // ---------- Outputs ----------

  async setOutputA(deviceId) {
    await this.init();
    const el = this.busAEl;
    if (typeof el.setSinkId === 'function') {
      await el.setSinkId(deviceId || '');
    }
    await el.play();
  }

  async setOutputB(deviceId) {
    await this.init();
    const el = this.busBEl;
    if (!deviceId) {
      el.pause();
      return;
    }
    await el.setSinkId(deviceId);
    await el.play();
  }

  // ---------- Parameters ----------

  apply(s) {
    if (!this.n) return;
    const n = this.n;
    const t = this.ctx.currentTime;
    const set = (param, v, tc = 0.03) => param.setTargetAtTime(v, t, tc);
    const fx = s.fxPower;
    const amt = (on, v) => (fx && on ? v / 10 : 0);

    // Input stage: gain, swap, mono, balance
    set(n.input.gain, s.inMute ? 0 : dbToLin(s.inGain));
    const bl = s.balance > 0 ? 1 - s.balance : 1;
    const br = s.balance < 0 ? 1 + s.balance : 1;
    let m = s.swap ? [0, 1, 1, 0] : [1, 0, 0, 1];
    if (s.inMono) m = [0.5, 0.5, 0.5, 0.5];
    n.inMatrix.set(m[0] * bl, m[1] * br, m[2] * bl, m[3] * br);

    set(n.bass.gain, s.bass);
    set(n.mid.gain, s.mid);
    set(n.high.gain, s.high);

    const speech = fx && s.speech;
    set(n.spHP.frequency, speech ? 120 : 10);
    set(n.spMud.gain, speech ? -3 : 0);
    set(n.spPres.gain, speech ? 5 : 0);

    n.eq.forEach((f, i) => set(f.gain, fx && s.eqOn ? s.eq[i] : 0));

    const hb = amt(s.hyperBassOn, s.hyperBass);
    set(n.hbShelf.gain, hb * 10);
    set(n.hbHarm.gain, hb * 1.2);

    const fid = amt(s.fidelityOn, s.fidelity);
    set(n.fidShelf.gain, fid * 6);
    set(n.fidEx.gain, fid * 0.6);

    const sur = amt(s.surroundOn, s.surround);
    const hp = fx && s.headphones;
    const w = hp ? 1 + sur * 0.7 : 1 + sur * 1.4;
    n.width.set((1 + w) / 2, (1 - w) / 2, (1 - w) / 2, (1 + w) / 2);
    set(n.sideEcho.gain, sur * (hp ? 0.25 : 0.45));

    set(n.hpDirL.gain, hp ? 0.85 : 1);
    set(n.hpDirR.gain, hp ? 0.85 : 1);
    set(n.hpXL.gain, hp ? 0.26 : 0);
    set(n.hpXR.gain, hp ? 0.26 : 0);

    const amb = amt(s.ambienceOn, s.ambience);
    set(n.revWet.gain, amb * 0.6);

    const dyn = amt(s.dynBoostOn, s.dynBoost);
    set(n.comp.threshold, dyn > 0 ? -12 - dyn * 16 : 0);
    set(n.comp.ratio, dyn > 0 ? 1.5 + dyn * 2.5 : 1);
    set(n.comp.knee, 8);
    set(n.comp.attack, 0.005);
    set(n.comp.release, 0.2);
    set(n.compMakeup.gain, dbToLin(dyn * 9));

    const bus = (b, gainDb, mute, mono, send, lim) => {
      set(b.gain.gain, mute ? 0 : dbToLin(gainDb));
      if (mono) b.mono.set(0.5, 0.5, 0.5, 0.5);
      else b.mono.set(1, 0, 0, 1);
      set(b.lim.threshold, lim ? -1 : 0);
      set(b.lim.ratio, lim ? 20 : 1);
      set(b.send.gain, send ? 1 : 0);
    };
    bus(n.busA, s.aGain, s.aMute, s.aMono, s.sendA, s.aLimit);
    bus(n.busB, s.bGain, s.bMute, s.bMono, s.sendB, s.bLimit);

    // Independent synchro delay per output (0..500 ms)
    const dA = Math.max(0, Math.min(0.5, (s.aDelay || 0) / 1000));
    const dB = Math.max(0, Math.min(0.5, (s.bDelay || 0) / 1000));
    set(n.delayA.delayTime, dA, 0.015);
    set(n.delayB.delayTime, dB, 0.015);
  }

  // ---------- Metering ----------

  levels() {
    if (!this.n) return { inL: 0, inR: 0, aL: 0, aR: 0, bL: 0, bR: 0 };
    const b = this.meterBuf;
    const n = this.n;
    return {
      inL: peakLevel(n.inAnL, b),
      inR: peakLevel(n.inAnR, b),
      aL: peakLevel(n.busA.anL, b),
      aR: peakLevel(n.busA.anR, b),
      bL: peakLevel(n.busB.anL, b),
      bR: peakLevel(n.busB.anR, b),
    };
  }

  /** Returns `count` log-spaced band levels (0..1) between 40 Hz and 14 kHz. */
  spectrum(count) {
    const out = new Array(count).fill(0);
    if (!this.n) return out;
    const a = this.n.analyser;
    a.getFloatFrequencyData(this.freqBuf);
    const binHz = this.ctx.sampleRate / a.fftSize;
    const lo = 40;
    const hi = 14000;
    for (let b = 0; b < count; b++) {
      const f0 = lo * Math.pow(hi / lo, b / count);
      const f1 = lo * Math.pow(hi / lo, (b + 1) / count);
      const i0 = Math.max(1, Math.floor(f0 / binHz));
      const i1 = Math.min(this.freqBuf.length - 1, Math.max(i0, Math.floor(f1 / binHz)));
      let maxDb = -Infinity;
      for (let i = i0; i <= i1; i++) maxDb = Math.max(maxDb, this.freqBuf[i]);
      out[b] = Math.max(0, Math.min(1, (maxDb + 85) / 75));
    }
    return out;
  }
}
