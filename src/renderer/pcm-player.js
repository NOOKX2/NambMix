// Plays interleaved stereo Float32 PCM pushed from the main thread, resampling if the
// source rate differs, with a small jitter buffer and drift correction.
class PcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 48000 * 4; // frames (4 s at 48 kHz)
    this.l = new Float32Array(this.size);
    this.r = new Float32Array(this.size);
    this.write = 0;
    this.read = 0;
    this.ratio = 1;
    this.primed = false;
    this.target = Math.round(sampleRate * 0.04);
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'rate') {
        this.ratio = m.rate / sampleRate;
        return;
      }
      if (m.type === 'reset') {
        this.write = 0;
        this.read = 0;
        this.primed = false;
        return;
      }
      const pcm = m;
      const frames = pcm.length >> 1;
      let w = this.write;
      for (let i = 0; i < frames; i++) {
        this.l[w] = pcm[i * 2];
        this.r[w] = pcm[i * 2 + 1];
        w = (w + 1) % this.size;
      }
      this.write = w;
    };
  }

  buffered() {
    return (this.write - Math.floor(this.read) + this.size) % this.size;
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const n = L.length;
    let avail = this.buffered();

    if (!this.primed) {
      if (avail < this.target) {
        L.fill(0);
        R.fill(0);
        return true;
      }
      this.primed = true;
    }

    // Keep latency bounded: if too much has queued up, jump close to the write head.
    if (avail > this.target * 4) {
      this.read = (this.write - this.target + this.size) % this.size;
      avail = this.target;
    }

    // Gentle drift correction around the target fill level.
    const drift = (avail - this.target) / this.target;
    const step = this.ratio * (1 + Math.max(-0.005, Math.min(0.005, drift * 0.002)));

    for (let i = 0; i < n; i++) {
      if (this.buffered() < 2) {
        L.fill(0, i);
        R.fill(0, i);
        this.primed = false;
        break;
      }
      const i0 = Math.floor(this.read);
      const i1 = (i0 + 1) % this.size;
      const f = this.read - i0;
      L[i] = this.l[i0] + (this.l[i1] - this.l[i0]) * f;
      R[i] = this.r[i0] + (this.r[i1] - this.r[i0]) * f;
      this.read += step;
      if (this.read >= this.size) this.read -= this.size;
    }
    return true;
  }
}

registerProcessor('pcm-player', PcmPlayer);
