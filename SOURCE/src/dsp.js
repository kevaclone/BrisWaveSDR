/* DSP worker: unsigned 8-bit IQ in, 48 kHz stereo audio and spectrum out. */
'use strict';
const AUDIO = 48000;

function lowpass(n, cutoff, fs) {          // Blackman-windowed sinc
  const h = new Float32Array(n), fc = cutoff / fs, m = (n - 1) / 2;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - m;
    const s = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    h[i] = s * (0.42 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (n - 1)));
    sum += h[i];
  }
  for (let i = 0; i < n; i++) h[i] /= sum;
  return h;
}

/* Decimating FIR for one real stream; keeps history between blocks. */
class Fir {
  constructor(taps, dec = 1) { this.h = taps; this.dec = dec; this.hist = new Float32Array(taps.length - 1); this.phase = 0; }
  run(x) {
    const h = this.h, n = h.length, buf = new Float32Array(n - 1 + x.length);
    buf.set(this.hist); buf.set(x, n - 1);
    const out = new Float32Array(Math.max(0, Math.ceil((x.length - this.phase) / this.dec)));
    let o = 0, i = this.phase;
    for (; i < x.length; i += this.dec) {
      let acc = 0;
      for (let k = 0; k < n; k++) acc += h[k] * buf[i + k];
      out[o++] = acc;
    }
    this.phase = i - x.length;
    this.hist = buf.slice(buf.length - (n - 1));
    return out;
  }
}

/* Numerically controlled oscillator: multiplies complex data in place by exp(j*w*n). */
class Nco {
  constructor() { this.ph = 0; this.w = 0; }
  set(freq, fs) { this.w = 2 * Math.PI * freq / fs; }
  mix(re, im) {
    let c = Math.cos(this.ph), s = Math.sin(this.ph);
    const cw = Math.cos(this.w), sw = Math.sin(this.w);
    for (let i = 0; i < re.length; i++) {
      const a = re[i], b = im[i];
      re[i] = a * c - b * s; im[i] = a * s + b * c;
      const t = c * cw - s * sw; s = c * sw + s * cw; c = t;
    }
    this.ph = (this.ph + this.w * re.length) % (2 * Math.PI);
  }
}

class Resampler {                          // linear interpolation, input already band-limited
  constructor(from, to) { this.step = from / to; this.pos = 0; this.last = 0; }
  run(x) {
    const out = [];
    let p = this.pos;                      // position relative to x[-1]
    while (p < x.length) {
      const i = Math.floor(p), f = p - i;
      const a = i === 0 ? this.last : x[i - 1], b = x[i];
      out.push(a + (b - a) * f);
      p += this.step;
    }
    this.pos = p - x.length;
    if (x.length) this.last = x[x.length - 1];
    return Float32Array.from(out);
  }
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2;
        const vr = re[q] * cr - im[q] * ci, vi = re[q] * ci + im[q] * cr;
        re[q] = re[p] - vr; im[q] = im[p] - vi; re[p] += vr; im[p] += vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

class Receiver {
  constructor() {
    this.fs = 1024000; this.mode = 'WFM'; this.bw = 180000; this.offset = 0;
    this.squelch = -100; this.pitch = 700; this.stereo = true; this.nr = false;
    this.fftSize = 4096; this.fftBuf = []; this.sinceFft = 0;
    this.spec = new Float32Array(this.fftSize);
    this.win = new Float32Array(this.fftSize);
    let s = 0;
    for (let i = 0; i < this.fftSize; i++) { this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / this.fftSize); s += this.win[i]; }
    this.winSum = s;
    this.nco = new Nco();
    this.dcI = 0; this.dcQ = 0;
    this.build();
  }
  config(c) {
    const rebuild = ['fs', 'mode', 'bw', 'pitch'].some(k => k in c && c[k] !== this[k]);
    Object.assign(this, c);
    if (rebuild) this.build(); else this.nco.set(-this.offset, this.fs);
  }
  build() {
    const fs = this.fs;
    this.nco.set(-this.offset, fs);
    const d1 = Math.max(1, Math.round(fs / 256000));
    this.if1 = fs / d1;
    const taps1 = lowpass(Math.max(33, 12 * d1 + 1), this.mode === 'WFM' ? Math.min(110000, this.bw / 2 + 15000) : 60000, fs);
    this.f1i = new Fir(taps1, d1); this.f1q = new Fir(taps1, d1);
    this.agc = 0.05; this.dc = 0; this.pr = 1; this.pi = 0; this.deemL = 0; this.deemR = 0;
    this.sqOpen = false; this.floor = 0;
    if (this.mode === 'WFM') {
      const t = lowpass(65, this.bw / 2, this.if1);
      this.chi = new Fir(t); this.chq = new Fir(t);
      const d2 = 4;
      this.afs = this.if1 / d2;
      const a = lowpass(97, 15000, this.if1);
      this.monoF = new Fir(a, d2); this.diffF = new Fir(a, d2);
      this.pll = 0; this.pllW = 2 * Math.PI * 19000 / this.if1; this.pllI = 0; this.pilot = 0; this.pI = 0; this.pQ = 0;
    } else {
      const d2 = 8;
      this.if2 = this.if1 / d2; this.afs = this.if2;
      const a = lowpass(129, 14000, this.if1);
      this.d2i = new Fir(a, d2); this.d2q = new Fir(a, d2);
      const m = this.mode;
      let half = this.bw / 2;
      this.shift = 0;                      // centre of the wanted passband relative to carrier
      if (m === 'USB') this.shift = 150 + this.bw / 2;
      if (m === 'LSB') this.shift = -(150 + this.bw / 2);
      const n = m === 'CW' ? 511 : (m === 'USB' || m === 'LSB') ? 255 : 127;
      const t = lowpass(n, Math.min(half, this.if2 * 0.45), this.if2);
      this.chi = new Fir(t); this.chq = new Fir(t);
      this.down = new Nco(); this.down.set(-this.shift, this.if2);
      this.up = new Nco(); this.up.set(m === 'CW' ? this.pitch : this.shift, this.if2);
      this.audioF = new Fir(lowpass(63, m === 'NFM' ? 3200 : Math.min(6000, this.bw), this.if2));
    }
    this.resL = new Resampler(this.afs, AUDIO); this.resR = new Resampler(this.afs, AUDIO);
  }

  process(bytes) {
    const n = bytes.length >> 1;
    const re = new Float32Array(n), im = new Float32Array(n);
    let si = 0, sq = 0, clip = 0;
    for (let i = 0; i < n; i++) {
      const a = bytes[2 * i], b = bytes[2 * i + 1];
      if (a === 0 || a === 255 || b === 0 || b === 255) clip++;
      re[i] = (a - 127.4) / 128; im[i] = (b - 127.4) / 128;
      si += re[i]; sq += im[i];
    }
    this.dcI += 0.05 * (si / n - this.dcI); this.dcQ += 0.05 * (sq / n - this.dcQ);
    for (let i = 0; i < n; i++) { re[i] -= this.dcI; im[i] -= this.dcQ; }

    const out = {};
    this.sinceFft += n;
    if (this.sinceFft >= this.fs / 22 && n >= this.fftSize) {
      this.sinceFft = 0;
      out.spectrum = this.spectrum(re, im);
    }
    if (this.mode === 'DAB') return Object.assign(out, { clip: clip / n });

    this.nco.mix(re, im);
    let i1 = this.f1i.run(re), q1 = this.f1q.run(im);
    let L, R = null, power = 0;
    if (this.mode === 'WFM') {
      i1 = this.chi.run(i1); q1 = this.chq.run(q1);
      const m = new Float32Array(i1.length), diff = new Float32Array(i1.length), phase = new Float32Array(i1.length);
      const k = this.if1 / (2 * Math.PI * 75000);
      for (let j = 0; j < i1.length; j++) {
        const a = i1[j], b = q1[j];
        power += a * a + b * b;
        m[j] = Math.atan2(b * this.pr - a * this.pi, a * this.pr + b * this.pi) * k;
        this.pr = a; this.pi = b;
        // 19 kHz pilot PLL, then recover L-R from the 38 kHz subcarrier
        const s = Math.sin(this.pll), c = Math.cos(this.pll);
        this.pI += 0.002 * (m[j] * s - this.pI); this.pQ += 0.002 * (m[j] * c - this.pQ);
        const err = Math.atan2(this.pQ, this.pI);
        this.pllI += 0.0000015 * err;
        this.pll += this.pllW + this.pllI + 0.004 * err;
        if (this.pll > 2 * Math.PI) this.pll -= 2 * Math.PI;
        this.pilot += 0.0002 * (this.pI - this.pilot);
        phase[j] = this.pll;
        diff[j] = m[j] * 4 * s * c;        // 2*sin(2*theta)
      }
      const mono = this.monoF.run(m), d = this.diffF.run(diff);
      const locked = this.stereo && this.pilot > 0.02;
      const al = 1 - Math.exp(-1 / (this.afs * 50e-6));   // 50 us de-emphasis (Australia)
      L = new Float32Array(mono.length); R = new Float32Array(mono.length);
      for (let j = 0; j < mono.length; j++) {
        const df = locked ? d[j] : 0;
        this.deemL += al * (mono[j] + df - this.deemL);
        this.deemR += al * (mono[j] - df - this.deemR);
        L[j] = this.deemL * 0.6; R[j] = this.deemR * 0.6;
      }
      out.stereo = locked;
      if (this.pilot > 0.02) { out.mpx = m; out.phase = phase; }
    } else {
      const ci = this.d2i.run(i1), cq = this.d2q.run(q1);
      this.down.mix(ci, cq);
      const fi = this.chi.run(ci), fq = this.chq.run(cq);
      for (let j = 0; j < fi.length; j++) power += fi[j] * fi[j] + fq[j] * fq[j];
      L = new Float32Array(fi.length);
      if (this.mode === 'NFM') {
        const k = this.if2 / (2 * Math.PI * 5000);
        for (let j = 0; j < fi.length; j++) {
          const a = fi[j], b = fq[j];
          L[j] = Math.atan2(b * this.pr - a * this.pi, a * this.pr + b * this.pi) * k * 0.5;
          this.pr = a; this.pi = b;
        }
        out.disc = L.slice();
        L = this.audioF.run(L);
      } else if (this.mode === 'AM') {
        for (let j = 0; j < fi.length; j++) {
          const env = Math.hypot(fi[j], fq[j]);
          this.dc += 0.002 * (env - this.dc);            // carrier level doubles as AGC
          L[j] = (env - this.dc) / (this.dc + 1e-5) * 0.45;
        }
        L = this.audioF.run(L);
      } else {                                           // USB, LSB, CW
        this.up.mix(fi, fq);
        for (let j = 0; j < fi.length; j++) {
          const v = fi[j], a = Math.abs(v);
          this.agc += (a > this.agc ? 0.02 : 0.00008) * (a - this.agc);
          L[j] = v / (this.agc + 2e-4) * 0.3;
        }
      }
    }
    const db = 10 * Math.log10(power / Math.max(1, this.mode === 'WFM' ? i1.length : L.length) + 1e-12);
    out.level = db;
    const open = this.squelch <= -100 || db > this.squelch;
    this.sqOpen = open;
    out.open = open;
    if (!open) { L.fill(0); if (R) R.fill(0); }
    for (let j = 0; j < L.length; j++) L[j] = Math.max(-1, Math.min(1, L[j]));
    out.left = this.resL.run(L);
    out.right = R ? this.resR.run(R) : out.left.slice();
    out.clip = clip / n;
    return out;
  }

  spectrum(re, im) {
    const N = this.fftSize, acc = new Float32Array(N);
    const frames = Math.min(3, Math.floor(re.length / N));
    for (let f = 0; f < frames; f++) {
      const a = new Float32Array(N), b = new Float32Array(N);
      for (let i = 0; i < N; i++) { a[i] = re[f * N + i] * this.win[i]; b[i] = im[f * N + i] * this.win[i]; }
      fft(a, b);
      for (let i = 0; i < N; i++) { const k = (i + N / 2) % N; acc[i] += a[k] * a[k] + b[k] * b[k]; }
    }
    const out = new Float32Array(N), g = frames * this.winSum * this.winSum;
    for (let i = 0; i < N; i++) out[i] = 10 * Math.log10(acc[i] / g + 1e-12);
    return out;
  }
}

/* Built-in test signals so the app can be tried with no dongle. */
class Demo {
  constructor() { this.t = 0; this.ph = []; }
  block(n, fs, centre, mode) {
    const out = new Uint8Array(n * 2);
    const step = centre > 30e6 ? 200000 : 9000;
    const sigs = [];
    for (let k = Math.ceil((centre - fs / 2) / step); k * step < centre + fs / 2; k++) {
      const h = Math.abs(Math.sin(k * 12.9898) * 43758.5453) % 1;
      if (h > 0.6) sigs.push({ f: k * step - centre, a: 0.04 + (h - 0.6) * 0.5, k });
    }
    const acc = new Float32Array(n * 2);
    for (const s of sigs.slice(0, 10)) {
      let ph = this.ph[((s.k % 997) + 997) % 997] || 0;
      const tone = 400 + (Math.abs(s.k) % 7) * 130, wide = step > 100000;
      let mt = 2 * Math.PI * tone * this.t / fs % (2 * Math.PI);
      const mw = 2 * Math.PI * tone / fs, cw = Math.cos(mw), sw = Math.sin(mw);
      let mc = Math.cos(mt), ms = Math.sin(mt);
      for (let i = 0; i < n; i++) {
        const amp = wide ? s.a : s.a * (1 + 0.6 * ms);
        ph += 2 * Math.PI * (s.f + (wide ? 60000 * ms : 0)) / fs;
        acc[2 * i] += amp * Math.cos(ph); acc[2 * i + 1] += amp * Math.sin(ph);
        const tmp = mc * cw - ms * sw; ms = mc * sw + ms * cw; mc = tmp;
      }
      this.ph[((s.k % 997) + 997) % 997] = ph % (2 * Math.PI);
    }
    for (let i = 0; i < n * 2; i++) out[i] = Math.max(0, Math.min(255, 127.4 + 128 * (acc[i] * 0.5 + (Math.random() - 0.5) * 0.02)));
    this.t += n;
    return out;
  }
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  const rx = new Receiver(), demo = new Demo();
  let demoTimer = null, demoCentre = 100e6, dab = null, dabResL = null, dabResR = null, dabRate = 0, lastStatus = 0;
  const dabReceiver = () => dab || (dab = new DAB.Receiver(Uint8Array.from(atob(FAAD_B64), c => c.charCodeAt(0)), fft));
  const runDab = bytes => {
    const r = dabReceiver();
    r.push(bytes);
    const a = r.takeAudio();
    if (a) {
      if (a.rate !== dabRate) { dabRate = a.rate; dabResL = new Resampler(a.rate, AUDIO); dabResR = new Resampler(a.rate, AUDIO); }
      send({ left: dabResL.run(a.left), right: dabResR.run(a.right) });
    }
    if (r.slide !== slide) { slide = r.slide; self.postMessage({ slide }); }
    if (performance.now() - lastStatus > 500) { lastStatus = performance.now(); self.postMessage({ dab: r.status() }); }
  };
  const send = out => {
    const t = [];
    for (const k of ['spectrum', 'left', 'right']) if (out[k]) t.push(out[k].buffer);
    self.postMessage(out, t);
  };
  let decoder = null, found = new Map(), count = 0, sent = 0;
  let slide = null, tuned = '';
  let rds = null, tones = null; // made on first use: their code is loaded after this file
  const extras = () => {
    if (rds) return;
    rds = new EXTRAS.Rds(x => self.postMessage({ prog: { rds: x } }));
    tones = new EXTRAS.Tones(x => self.postMessage({ prog: x }));
  };
  // data that rides along with whatever is being listened to
  const programme = o => {
    extras();
    if (o.mpx) rds.process(o.mpx, o.phase, rx.if1, lowpass);
    if (o.disc && o.open) tones.process(o.disc, rx.if2);
    delete o.mpx; delete o.phase; delete o.disc;
  };
  const runData = bytes => {
    const before = decoder.msgs;
    for (const x of decoder.push(bytes)) found.set(x.icao || Symbol(), x); // aircraft updates replace older ones
    count += decoder.msgs - before;
    if (performance.now() - sent < 500) return;
    sent = performance.now();
    self.postMessage({ decoded: { type: decoder.type, items: [...found.values()], count, level: decoder.level, clip: decoder.clip || 0 } });
    found = new Map(); count = 0;
  };
  self.onmessage = e => {
    const m = e.data;
    if (m.cmd === 'iq') {
      const bytes = new Uint8Array(m.buf);
      try { const o = rx.process(bytes); programme(o); send(o); if (decoder) runData(bytes); else if (rx.mode === 'DAB') runDab(bytes); }
      finally { self.postMessage({ ack: 1 }); }
    }
    else if (m.cmd === 'data') { decoder = m.type ? new DEC.Decoder(m.type, m.freq) : null; found = new Map(); count = 0; }
    else if (m.cmd === 'dabReset') { dabReceiver().reset(); }
    else if (m.cmd === 'dabSelect') { dabReceiver().select(m.sid); }
    else if (m.cmd === 'config') {
      if (m.centre) demoCentre = m.centre;
      rx.config(m.config || {});
      const now = `${demoCentre + rx.offset} ${rx.mode}`;
      if (now !== tuned) { tuned = now; extras(); rds.reset(); tones.reset(); self.postMessage({ prog: null }); }
    }
    else if (m.cmd === 'demo') {
      clearInterval(demoTimer);
      if (m.on) {
        let next = performance.now();
        demoTimer = setInterval(() => {
          const n = 16384, dur = n / rx.fs * 1000;
          let i = 0;
          while (next < performance.now() && i++ < 4) { send(rx.process(demo.block(n, rx.fs, demoCentre, rx.mode))); next += dur; }
          if (next < performance.now() - 200) next = performance.now();
        }, 10);
      }
    }
  };
}
if (typeof module !== 'undefined') module.exports = { Receiver, Demo, lowpass, fft };
