/* DAB+ receiver (transmission mode I) for BrisWave SDR, following ETSI EN 300 401 and TS 102 563.
   AAC audio is decoded by FAAD2 compiled to WebAssembly. GPL-2.0-or-later. */
'use strict';
const DAB = (() => {
const EARLY = 128, FS = 2048000, TU = 2048, TG = 504, TS = 2552, TNULL = 2656, TF = 196608, K = 1536;

/* ---------- constant tables ---------- */
const FREQMAP = (() => {                   // frequency interleaver: QPSK symbol n -> carrier
  const map = []; let p = 0;
  for (let i = 0; i < TU; i++) {
    if (p >= 256 && p <= 1792 && p !== 1024) map.push(p - 1024);
    p = (13 * p + 511) % TU;
  }
  return map;
})();
const PHASE_H = [
  [0,2,0,0,0,0,1,1,2,0,0,0,2,2,1,1, 0,2,0,0,0,0,1,1,2,0,0,0,2,2,1,1],
  [0,3,2,3,0,1,3,0,2,1,2,3,2,3,3,0, 0,3,2,3,0,1,3,0,2,1,2,3,2,3,3,0],
  [0,0,0,2,0,2,1,3,2,2,0,2,2,0,1,3, 0,0,0,2,0,2,1,3,2,2,0,2,2,0,1,3],
  [0,1,2,1,0,3,3,2,2,3,2,1,2,1,3,2, 0,1,2,1,0,3,3,2,2,3,2,1,2,1,3,2]];
// [i, n] for each block of 32 carriers, from -768 to +768
const PHASE_IN = '01 12 20 31 03 12 22 33 02 11 22 33 01 12 23 33 02 12 22 31 01 13 21 32 03 31 21 11 02 32 21 10 02 32 23 13 00 32 21 13 03 33 23 10 03 30 21 11'
  .split(' ').map(s => [+s[0], +s[1]]);
const PRS = (() => {                       // phase reference symbol, indexed by FFT bin
  const re = new Float32Array(TU), im = new Float32Array(TU);
  for (let b = 0; b < 48; b++) {
    const [i, n] = PHASE_IN[b], first = b < 24 ? -768 + 32 * b : 1 + 32 * (b - 24);
    for (let j = 0; j < 32; j++) {
      const q = (PHASE_H[i][j] + n) % 4, bin = (first + j + TU) % TU;
      re[bin] = [1, 0, -1, 0][q]; im[bin] = [0, 1, 0, -1][q];
    }
  }
  return { re, im };
})();
const PCODES = [                           // puncturing vectors PI 1..24, ones per group of four
  '21111111','21112111','21212111','21212121','22212121','22212221','22222221','22222222',
  '32222222','32223222','32323222','32323232','33323232','33323332','33333332','33333333',
  '43333333','43334333','43434333','43434343','44434343','44434443','44444443','44444444']
  .map(s => s.replace(/ /g, '').split('').flatMap(d => [1, 1, 1, 1].map((_, k) => k < +d ? 1 : 0)));
const PI_X = [1,1,0,0, 1,1,0,0, 1,1,0,0, 1,1,0,0, 1,1,0,0, 1,1,0,0];
const TI_MAP = [0,8,4,12,2,10,6,14,1,9,5,13,3,11,7,15];

/* ---------- protection ---------- */
function eepProfile(option, level, size) { // -> {bitrate, parts: [[blocks, PI], ...]}
  if (option === 0) {
    const n = size / [12, 8, 6, 4][level], br = 8 * n;
    const p = [[[6*n-3, 24], [3, 23]], br === 8 ? [[5, 13], [1, 12]] : [[2*n-3, 14], [4*n+3, 13]],
               [[6*n-3, 8], [3, 7]], [[4*n-3, 3], [2*n+3, 2]]][level];
    return Number.isInteger(n) ? { bitrate: br, parts: p } : null;
  }
  const n = size / [27, 21, 18, 15][level], br = 32 * n;
  const pi = [[10, 9], [6, 5], [4, 3], [2, 1]][level];
  return Number.isInteger(n) ? { bitrate: br, parts: [[24*n-3, pi[0]], [3, pi[1]]] } : null;
}
const FIC_PARTS = [[21, 16], [3, 15]];
function punctureMask(parts) {
  const m = [];
  for (const [blocks, pi] of parts) for (let i = 0; i < blocks * 128; i++) m.push(PCODES[pi - 1][i % 32]);
  return Uint8Array.from(m.concat(PI_X));
}
function depuncture(soft, offset, mask) {
  const out = new Float32Array(mask.length);
  for (let i = 0, j = offset; i < mask.length; i++) if (mask[i]) out[i] = soft[j++];
  return out;
}

/* ---------- rate 1/4, K=7 Viterbi; soft value > 0 means bit 0 ---------- */
const GEN = [0o133, 0o171, 0o145, 0o133];
const parity = x => { let p = 0; while (x) { p ^= x & 1; x >>= 1; } return p; };
const OUT = Uint8Array.from({ length: 128 }, (_, r) => GEN.reduce((a, g, j) => a | parity(r & g) << j, 0));
function viterbi(sym) {
  const steps = sym.length / 4, dec = new Uint8Array(steps * 64), bm = new Float32Array(16);
  let cur = new Float32Array(64).fill(-1e30), nxt = new Float32Array(64);
  cur[0] = 0;
  for (let t = 0; t < steps; t++) {
    const a = sym[4*t], b = sym[4*t+1], c = sym[4*t+2], d = sym[4*t+3];
    for (let o = 0; o < 16; o++) bm[o] = (o & 1 ? -a : a) + (o & 2 ? -b : b) + (o & 4 ? -c : c) + (o & 8 ? -d : d);
    for (let ns = 0; ns < 64; ns++) {
      const bit = ns >> 5, s0 = (ns & 31) << 1;
      const m0 = cur[s0] + bm[OUT[bit << 6 | s0]], m1 = cur[s0 | 1] + bm[OUT[bit << 6 | s0 | 1]];
      if (m1 > m0) { nxt[ns] = m1; dec[t * 64 + ns] = 1; } else nxt[ns] = m0;
    }
    const tmp = cur; cur = nxt; nxt = tmp;
  }
  const bits = new Uint8Array(steps - 6);
  let state = 0;                                            // the encoder is flushed to zero
  for (let t = steps - 1; t >= 0; t--) {
    if (t < bits.length) bits[t] = state >> 5;
    state = ((state & 31) << 1) | dec[t * 64 + state];
  }
  return bits;
}
function prbs(n) {                                          // energy dispersal, x^9 + x^5 + 1
  const out = new Uint8Array(n); let r = 0x1ff;
  for (let i = 0; i < n; i++) { const b = ((r >> 8) ^ (r >> 4)) & 1; r = ((r << 1) | b) & 0x1ff; out[i] = b; }
  return out;
}
function packBytes(bits) {
  const out = new Uint8Array(bits.length >> 3);
  for (let i = 0; i < out.length * 8; i++) out[i >> 3] |= bits[i] << (7 - (i & 7));
  return out;
}
function crc16(d, start, end, poly = 0x1021, init = 0xffff) {
  let c = init;
  for (let i = start; i < end; i++) {
    c ^= d[i] << 8;
    for (let k = 0; k < 8; k++) c = (c & 0x8000 ? (c << 1) ^ poly : c << 1) & 0xffff;
  }
  return c;
}
const crcOk = (d, start, len) => (crc16(d, start, start + len) ^ 0xffff) === (d[start + len] << 8 | d[start + len + 1]);

/* ---------- Reed-Solomon (120,110) over GF(256), poly 0x11D ---------- */
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;
function rsCorrect(cw) {                                    // corrects in place; returns errors or -1
  const n = cw.length, syn = new Uint8Array(10);
  let bad = 0;
  for (let j = 0; j < 10; j++) {
    let s = 0;
    for (let i = 0; i < n; i++) s = mul(s, EXP[j]) ^ cw[i];
    syn[j] = s; bad |= s;
  }
  if (!bad) return 0;
  let C = [1], B = [1], L = 0, m = 1, b = 1;                // Berlekamp-Massey
  for (let i = 0; i < 10; i++) {
    let d = syn[i];
    for (let k = 1; k <= L; k++) d ^= mul(C[k] || 0, syn[i - k]);
    if (!d) { m++; continue; }
    const T = C.slice(), f = mul(d, EXP[255 - LOG[b]]);
    for (let k = 0; k < B.length; k++) C[k + m] = (C[k + m] || 0) ^ mul(f, B[k]);
    if (2 * L <= i) { L = i + 1 - L; B = T; b = d; m = 1; } else m++;
  }
  if (L > 5) return -1;
  const omega = new Uint8Array(10);
  for (let i = 0; i < 10; i++) for (let k = 0; k <= i; k++) omega[i] ^= mul(C[k] || 0, syn[i - k]);
  let found = 0;
  for (let pos = 0; pos < n; pos++) {
    const power = n - 1 - pos, xi = EXP[(255 - power) % 255];   // inverse of the error locator
    let v = 0, x = 1;
    for (let k = 0; k <= L; k++) { v ^= mul(C[k] || 0, x); x = mul(x, xi); }
    if (v) continue;
    let o = 0, y = 1, dv = 0;
    for (let k = 0; k < 10; k++) { o ^= mul(omega[k], y); y = mul(y, xi); }
    for (let k = 1; k <= L; k += 2) dv ^= mul(C[k] || 0, EXP[(LOG[xi] * (k - 1)) % 255]);
    if (!dv) return -1;
    cw[pos] ^= mul(EXP[power], mul(o, EXP[255 - LOG[dv]]));    // first root is alpha^0
    found++;
  }
  return found === L ? found : -1;
}

/* ---------- DAB+ audio superframes ---------- */
class Superframe {
  constructor(onUnit) { this.onUnit = onUnit; this.frames = []; this.good = 0; this.bad = 0; this.corrected = 0; }
  push(frame) {
    this.frames.push(frame);
    if (this.frames.length < 5) return;
    const len = frame.length, sf = new Uint8Array(5 * len), s = sf.length / 120;
    this.frames.forEach((f, i) => sf.set(f, i * len));
    const cw = new Uint8Array(120);
    for (let r = 0; r < s; r++) {
      for (let c = 0; c < 120; c++) cw[c] = sf[c * s + r];
      const fixed = rsCorrect(cw);
      if (fixed > 0) { this.corrected += fixed; for (let c = 0; c < 120; c++) sf[c * s + r] = cw[c]; }
    }
    const info = this.header(sf, s * 110);
    if (!info) { this.frames.shift(); this.bad++; return; }   // slide until the fire code matches
    this.frames = [];
    for (let i = 0; i < info.starts.length - 1; i++) {
      const a = info.starts[i], n = info.starts[i + 1] - a - 2;
      if (n > 0 && crcOk(sf, a, n)) { this.good++; this.onUnit(sf.subarray(a, a + n), info); } else this.bad++;
    }
  }
  header(sf, dataLen) {
    if ((!sf[3] && !sf[4]) || crc16(sf, 2, 11, 0x782f, 0) !== (sf[0] << 8 | sf[1])) return null;
    const h = sf[2], dac = !!(h & 0x40), sbr = !!(h & 0x20), stereo = !!(h & 0x10), ps = !!(h & 0x08);
    const n = dac ? (sbr ? 3 : 6) : (sbr ? 2 : 4);
    const starts = [dac ? (sbr ? 6 : 11) : (sbr ? 5 : 8)];
    let bit = 24;
    for (let i = 1; i < n; i++, bit += 12) {
      let v = 0;
      for (let k = 0; k < 12; k++) v = v << 1 | (sf[(bit + k) >> 3] >> (7 - ((bit + k) & 7)) & 1);
      starts.push(v);
    }
    starts.push(dataLen);
    for (let i = 0; i < n; i++) if (starts[i] >= starts[i + 1]) return null;
    return { dac, sbr, stereo, ps, starts, key: h };
  }
}

/* AudioSpecificConfig with 960-sample frames and explicit SBR/PS signalling. */
function audioConfig({ dac, sbr, stereo, ps }) {
  const core = dac ? (sbr ? 6 : 3) : (sbr ? 8 : 5), ch = stereo ? 2 : 1;
  const a = [2 << 3 | core >> 1, (core & 1) << 7 | ch << 3 | 4];
  if (sbr) {
    a.push(0x56, 0xe5, 0x80 | (dac ? 3 : 5) << 3);
    if (ps) { a[a.length - 1] |= 0x05; a.push(0x48, 0x80); }
  }
  return a;
}
class Aac {
  constructor(wasm) {
    const env = {};
    for (const n of ['sin', 'cos', 'log', 'exp', 'pow', 'atan', 'atan2', 'log10', 'log2']) env[n] = Math[n];
    this.x = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env }).exports;
    this.key = -1;
  }
  put(bytes) { new Uint8Array(this.x.memory.buffer, this.x.aac_input(), bytes.length).set(bytes); }
  decode(unit, info) {
    if (info.key !== this.key) {
      const asc = audioConfig(info);
      this.put(asc);
      if (!this.x.aac_open(asc.length)) return null;
      this.key = info.key;
    }
    if (unit.length > 16384) return null;
    this.put(unit);
    const n = this.x.aac_decode(unit.length);
    if (n <= 0) return null;
    const ch = this.x.aac_channels(), pcm = new Float32Array(this.x.memory.buffer, this.x.aac_pcm(), n);
    const left = new Float32Array(n / ch), right = new Float32Array(n / ch);
    for (let i = 0; i < left.length; i++) { left[i] = pcm[i * ch]; right[i] = pcm[i * ch + (ch > 1 ? 1 : 0)]; }
    return { left, right, rate: this.x.aac_rate() };
  }
}

/* ---------- now-playing text carried alongside the audio ---------- */
const XPAD_LEN = [4, 6, 8, 12, 16, 24, 32, 48];
// Slideshow pictures: MOT data groups carried in X-PAD (ETSI EN 301 234).
class Mot {
  constructor(onSlide) { this.on = onSlide; this.want = 0; this.data = null; this.id = -1; this.parts = []; this.count = 0; }
  length(d) { // data group length indicator, sent just before each group
    if (d.length >= 4 && crcOk(d, 0, 2)) this.want = (d[0] & 0x3f) << 8 | d[1];
  }
  piece(start, d) {
    if (start) this.data = this.want ? [] : null;
    if (!this.data) return;
    for (const b of d) this.data.push(b);
    if (this.data.length < this.want) return;
    const g = this.data.slice(0, this.want);
    this.data = null; this.want = 0;
    this.group(g);
  }
  group(g) {
    if (g.length < 9 || !(g[0] & 0x40) || !crcOk(g, 0, g.length - 2)) return;
    const type = g[0] & 15;
    let at = 2 + (g[0] & 0x80 ? 2 : 0);
    if (type !== 4 || !(g[0] & 0x20) || !(g[0] & 0x10)) return; // only object bodies carry the picture
    const last = g[at] & 0x80, num = (g[at] & 0x7f) << 8 | g[at + 1];
    at += 2;
    const access = g[at++], idLen = access & 15;
    if (!(access & 0x10) || idLen < 2) return;
    const id = g[at] << 8 | g[at + 1];
    at += idLen;
    const size = (g[at] & 0x1f) << 8 | g[at + 1];
    at += 2;
    if (at + size > g.length - 2) return;
    if (id !== this.id) { this.id = id; this.parts = []; this.count = 0; }
    this.parts[num] = g.slice(at, at + size);
    if (last) this.count = num + 1;
    if (!this.count) return;
    for (let i = 0; i < this.count; i++) if (!this.parts[i]) return;
    const body = Uint8Array.from(this.parts.slice(0, this.count).flat());
    this.parts = []; this.count = 0;
    const mime = body[0] === 0xff && body[1] === 0xd8 ? 'image/jpeg' : body[0] === 0x89 && body[1] === 0x50 ? 'image/png' : null;
    if (mime) this.on({ mime, data: body });
  }
}

class Label {
  constructor(onText, onSlide) { this.onText = onText; this.mot = new Mot(onSlide || (() => {})); this.group = null; this.segs = []; this.toggle = -1; this.last = null; }
  unit(au) {                                                // PAD sits in an AAC data stream element
    if (au.length < 3 || au[0] >> 5 !== 4) return;
    let start = 2, len = au[1];
    if (len === 255) { len += au[2]; start = 3; }
    if (len < 2 || au.length < start + len) return;
    const xlen = len - 2, f0 = au[start + xlen], f1 = au[start + xlen + 1];
    const xpad = au.slice(start, start + xlen).reverse();   // X-PAD is sent back to front
    const kind = (f0 >> 4) & 3, hasCi = f1 & 2;
    if (f0 >> 6 || !kind) return;
    let list = [], used = 0;
    if (hasCi && kind === 1) { if (xlen && xpad[0] & 31) { list = [{ type: xpad[0] & 31, len: 3 }]; used = 1; } }
    else if (hasCi) {
      for (let i = 0; i < 4 && i < xlen; i++) { used++; if (!(xpad[i] & 31)) break; list.push({ type: xpad[i] & 31, len: XPAD_LEN[xpad[i] >> 5] }); }
    } else if (this.last) list = [this.last];
    if (!list.length) return;
    this.last = null;
    for (const s of list) {
      if (used + s.len > xlen) return;
      const data = xpad.subarray(used, used + s.len);
      used += s.len;
      if (s.type === 2 || s.type === 3) this.segment(s.type === 2, data);
      else if (s.type === 1) this.mot.length(data);
      else if (s.type === 12 || s.type === 13) this.mot.piece(s.type === 12, data);
      this.last = { type: s.type === 2 ? 3 : s.type === 12 ? 13 : s.type, len: s.len };
    }
    if (this.last) this.last.len = used;
  }
  segment(begin, data) {
    if (begin) this.group = [];
    if (!this.group) return;
    this.group.push(...data);
    const g = this.group, command = g[0] & 0x10, field = command ? 0 : (g[0] & 15) + 1;
    if (g.length < 4 + field) return;
    this.group = null;
    if (!crcOk(g, 0, 2 + field)) return;
    if (command) { if ((g[0] & 15) === 1) this.onText(''); return; }
    const toggle = g[0] >> 7, first = g[0] & 0x40, num = first ? 0 : (g[1] >> 4) & 7;
    if (toggle !== this.toggle) { this.segs = []; this.toggle = toggle; }
    this.segs[num] = { bytes: g.slice(2, 2 + field), end: g[0] & 0x20, charset: first ? g[1] >> 4 : null };
    const out = [];
    for (let i = 0; i < 8; i++) {
      const s = this.segs[i];
      if (!s) return;
      out.push(...s.bytes);
      if (s.end) return this.onText(text(out, this.segs[0].charset));
    }
  }
}
function text(bytes, charset) {
  const b = Uint8Array.from(bytes);
  return new TextDecoder(charset === 15 ? 'utf-8' : 'windows-1252').decode(b).replace(/[\x00-\x1f]/g, ' ').trim();
}

/* ---------- service information from the Fast Information Channel ---------- */
class Ensemble {
  constructor() { this.id = 0; this.label = ''; this.sub = {}; this.services = {}; }
  fib(d) {
    for (let p = 0; p < 30 && d[p] !== 0xff;) {
      const type = d[p] >> 5, len = d[p] & 31;
      if (!len || p + 1 + len > 30) break;
      const f = d.subarray(p + 1, p + 1 + len);
      if (type === 0) this.fig0(f); else if (type === 1) this.fig1(f);
      p += 1 + len;
    }
  }
  service(sid) { return this.services[sid] || (this.services[sid] = { sid, label: '', sub: -1, plus: false }); }
  fig0(f) {
    const oe = f[0] & 0x40, pd = f[0] & 0x20, ext = f[0] & 31;
    if (f[0] & 0x80 || oe) return;                          // next configuration / other ensemble
    let p = 1;
    if (ext === 1) {
      while (p + 3 <= f.length) {
        const id = f[p] >> 2, start = (f[p] & 3) << 8 | f[p + 1];
        if (f[p + 2] & 0x80) {
          if (p + 4 > f.length) break;
          this.sub[id] = { start, option: (f[p + 2] >> 4) & 7, level: (f[p + 2] >> 2) & 3, size: (f[p + 2] & 3) << 8 | f[p + 3] };
          p += 4;
        } else p += 3;                                      // UEP: used by older MP2 services only
      }
    } else if (ext === 2) {
      while (p < f.length) {
        const idLen = pd ? 4 : 2;
        if (p + idLen + 1 > f.length) break;
        let sid = 0;
        for (let i = 0; i < idLen; i++) sid = sid * 256 + f[p + i];
        p += idLen;
        const n = f[p++] & 15;
        for (let i = 0; i < n && p + 2 <= f.length; i++, p += 2) {
          if (f[p] >> 6 !== 0 || !(f[p + 1] & 2)) continue; // primary audio component only
          const s = this.service(sid);
          s.sub = f[p + 1] >> 2; s.plus = (f[p] & 63) === 63;
        }
      }
    }
  }
  fig1(f) {
    const charset = f[0] >> 4, ext = f[0] & 7;
    if (f[0] & 8 || ext > 1 || f.length < 19) return;
    const id = f[1] << 8 | f[2], label = text(f.subarray(3, 19), charset);
    if (ext === 0) { this.id = id; this.label = label; } else this.service(id).label = label;
  }
  list() {
    return Object.values(this.services).filter(s => s.label && this.sub[s.sub]).map(s => {
      const c = this.sub[s.sub], p = eepProfile(c.option, c.level, c.size);
      return { sid: s.sid, label: s.label, plus: s.plus, kbps: p ? p.bitrate : 0 };
    }).sort((a, b) => a.label.localeCompare(b.label));
  }
}

/* ---------- OFDM receiver ---------- */
class Receiver {
  constructor(wasm, fftFn) {
    this.fft = fftFn;
    this.aac = wasm ? new Aac(wasm) : null;
    this.buf = new Float32Array(2 * 6 * TF);
    this.fic = punctureMask(FIC_PARTS);
    this.ficPrbs = prbs(768);
    this.reset();
  }
  reset() {
    this.len = 0; this.base = 0; this.next = -1; this.offset = 0; this.slips = 0; this.aacErrors = 0; this.produced = 0;
    this.amp = null; this.variance = null; this.snr = null;
    this.ens = new Ensemble(); this.fibOk = 0; this.fibBad = 0;
    this.sid = null; this.clearAudio();
    this.out = { left: [], right: [] };
  }
  clearAudio() {
    this.hist = []; this.cfg = null; this.text = '';
    this.slide = null;
    this.label = new Label(t => { this.text = t; }, p => { this.slide = p; });
    this.superframe = new Superframe((au, info) => {
      this.label.unit(au);
      const a = this.aac && this.aac.decode(au, info);
      if (!a) { if (this.aac) this.aacErrors++; return; }
      this.produced += a.left.length / a.rate;
      this.format = `${info.sbr ? (info.ps ? 'HE-AAC v2' : 'HE-AAC') : 'AAC-LC'}${info.stereo || info.ps ? ' stereo' : ' mono'}`;
      this.out.rate = a.rate; this.out.left.push(a.left); this.out.right.push(a.right);
    });
    this.format = '';
  }
  select(sid) { this.sid = sid; this.clearAudio(); }

  push(bytes) {
    const n = bytes.length >> 1;
    if (this.len + n > this.buf.length / 2) this.drop(this.len + n - this.buf.length / 2);
    for (let i = 0, o = 2 * this.len; i < 2 * n; i++) this.buf[o + i] = (bytes[i] - 127.4) / 128;
    this.len += n;
    for (;;) {
      if (this.next < 0) { if (!this.acquire()) break; }
      else if (this.len < this.next + TF + TG + TU + 1100) break;   // includes the next reference symbol
      else this.frame();
    }
  }
  drop(n) {
    n = Math.min(n, this.len);
    this.buf.copyWithin(0, 2 * n, 2 * this.len);
    this.len -= n; this.base += n;
    if (this.next >= 0) { this.next -= n; if (this.next < 0) this.next = -1; }
  }
  /* FFT window of TU samples at buffer position p, with carrier offset removed. */
  symbol(p, re, im) {
    const w = -2 * Math.PI * this.offset / TU;
    const ph = w * ((this.base + p) % (TU * 100000));
    let c = Math.cos(ph), s = Math.sin(ph);
    const cw = Math.cos(w), sw = Math.sin(w);
    for (let i = 0; i < TU; i++) {
      const a = this.buf[2 * (p + i)], b = this.buf[2 * (p + i) + 1];
      re[i] = a * c - b * s; im[i] = a * s + b * c;
      const t = c * cw - s * sw; s = c * sw + s * cw; c = t;
    }
    this.fft(re, im);
  }
  /* Offset of the true symbol start from position p, using the phase reference symbol. */
  timing(p) {
    const re = new Float32Array(TU), im = new Float32Array(TU);
    this.symbol(p + TG, re, im);
    const a = new Float32Array(TU), b = new Float32Array(TU);
    for (let k = 0; k < TU; k++) {                          // conj(Y * conj(Z)), then forward FFT = inverse
      a[k] = re[k] * PRS.re[k] + im[k] * PRS.im[k];
      b[k] = -(im[k] * PRS.re[k] - re[k] * PRS.im[k]);
    }
    this.fft(a, b);
    let best = 0, at = 0, sum = 0;
    for (let i = 0; i < TU; i++) { const m = Math.hypot(a[i], b[i]); sum += m; if (m > best) { best = m; at = i; } }
    return { d: at > TU / 2 ? at - TU : at, quality: best / (sum / TU + 1e-12) };
  }
  /* Fractional carrier offset (in carrier spacings) from the cyclic prefix. */
  fineOffset(p) {
    let cr = 0, ci = 0;
    for (let s = 0; s < 20; s++) {
      for (let i = 100; i < TG - 20; i += 2) {
        const x = 2 * (p + s * TS + i), y = x + 2 * TU;
        cr += this.buf[y] * this.buf[x] + this.buf[y + 1] * this.buf[x + 1];
        ci += this.buf[y + 1] * this.buf[x] - this.buf[y] * this.buf[x + 1];
      }
    }
    return Math.atan2(ci, cr) / (2 * Math.PI);
  }
  coarseOffset(p) {                                         // whole carriers
    const re = new Float32Array(TU), im = new Float32Array(TU);
    this.symbol(p + TG - 100, re, im);
    let best = 0, shift = 0;
    for (let s = -40; s <= 40; s++) {
      let cr = 0, ci = 0;
      for (let k = -768; k < 768; k++) {
        if (k === 0 || k === -1) continue;
        const a = (k + TU) % TU, b = (k + 1 + TU) % TU, x = (k + s + TU) % TU, y = (k + 1 + s + TU) % TU;
        const rr = re[x] * re[y] + im[x] * im[y], ri = im[x] * re[y] - re[x] * im[y];
        const zr = PRS.re[a] * PRS.re[b] + PRS.im[a] * PRS.im[b], zi = PRS.im[a] * PRS.re[b] - PRS.re[a] * PRS.im[b];
        cr += rr * zr + ri * zi; ci += ri * zr - rr * zi;
      }
      // the 100-sample early window adds the same phase step to every carrier pair, so use magnitude
      const m = Math.hypot(cr, ci);
      if (m > best) { best = m; shift = s; }
    }
    return shift;
  }
  acquire() {
    if (this.len < 2 * TF + TS * 2) return false;
    const pow = i => this.buf[2 * i] ** 2 + this.buf[2 * i + 1] ** 2;
    let sum = 0, min = Infinity, at = 0, total = 0;
    for (let i = 0; i < TF + TNULL; i++) {
      sum += pow(i); total += i < TF ? pow(i) : 0;
      if (i >= TNULL) sum -= pow(i - TNULL);
      if (i >= TNULL - 1 && sum < min) { min = sum; at = i - TNULL + 1; }
    }
    const depth = (min / TNULL) / (total / TF + 1e-12);
    let start = at + TNULL;
    if (depth < 0.5 && start + 24 * TS < this.len) {
      // The null symbol only gives rough timing, and the offset measurement needs good timing:
      // estimate, correct the timing, then estimate again.
      for (let pass = 0; pass < 3; pass++) {
        this.offset = 0;
        const frac = this.fineOffset(start);
        this.offset = frac;
        this.offset = this.coarseOffset(start) + frac;
        const t = this.timing(start);
        if (start + t.d < 0) break;
        start += t.d;
        if (pass && Math.abs(t.d) <= 8 && t.quality > 8) {
          this.next = start; this.deaf = 0; this.hist = []; this.superframe.frames = [];
          return true;
        }
      }
    }
    this.drop(TF);
    return false;
  }
  /* After lost samples the next frame arrives early: look for its null symbol again. */
  relocate(expected) {
    const from = Math.max(0, expected - 110000), to = Math.min(this.len - TS - TG - 1100, expected + 3000);
    const pow = i => this.buf[2 * i] ** 2 + this.buf[2 * i + 1] ** 2;
    let sum = 0, min = Infinity, at = -1;
    for (let i = from; i < to; i++) {
      sum += pow(i);
      if (i - from >= TNULL) sum -= pow(i - TNULL);
      if (i - from >= TNULL - 1 && sum < min) { min = sum; at = i + 1; }
    }
    if (at < 0) return -1;
    const t = this.timing(at);
    return t.quality >= 8 && at + t.d >= 0 ? at + t.d : -1;
  }
  frame() {
    const p = this.next;
    // If the following frame is not where it should be, samples went missing inside this one.
    const after = this.timing(p + TF);
    const inPlace = after.quality >= 6 && Math.abs(after.d) <= 200;
    let following = after.quality >= 6 ? p + TF + after.d : this.relocate(p + TF);
    if (!inPlace) this.slips++;
    else {                                                  // follow slow drift using the cyclic prefix
      const frac = this.fineOffset(p), whole = Math.round(this.offset - frac);
      this.offset += 0.2 * (whole + frac - this.offset);
    }
    const soft = new Float32Array(75 * 2 * K);
    let prevRe = new Float32Array(TU), prevIm = new Float32Array(TU);
    let re = new Float32Array(TU), im = new Float32Array(TU);
    const last = this.sid === null ? 3 : 75;                 // only the FIC until a station is chosen
    this.symbol(p + TG - EARLY, prevRe, prevIm);
    for (let l = 1; l <= last; l++) {
      this.symbol(p + l * TS + TG - EARLY, re, im);
      const o = (l - 1) * 2 * K;
      for (let n = 0; n < K; n++) {
        const b = (FREQMAP[n] + TU) % TU;
        soft[o + n] = re[b] * prevRe[b] + im[b] * prevIm[b];
        soft[o + K + n] = im[b] * prevRe[b] - re[b] * prevIm[b];
      }
      [prevRe, re] = [re, prevRe]; [prevIm, im] = [im, prevIm];
    }
    this.weigh(soft, last);
    const before = this.fibOk;
    this.decodeFic(soft);
    this.deaf = this.fibOk > before ? 0 : this.deaf + 1;    // locked but decoding nothing: start again
    if (this.deaf > 8) following = -1;
    // A damaged frame goes in as "unknown" bits, which keeps the time de-interleaver in step.
    if (this.sid !== null) this.decodeMsc(inPlace ? soft : new Float32Array(soft.length));
    this.next = following;
    this.drop(following < 0 ? p + TF / 2 : following - TNULL - 100);
  }
  /* Scale each carrier by how trustworthy it is: faded or interfered carriers count for less. */
  weigh(soft, symbols) {
    const fresh = !this.amp;
    if (fresh) { this.amp = new Float32Array(K); this.variance = new Float32Array(K); }
    const alpha = fresh ? 1 : 0.25;
    let signal = 0, noise = 0;
    for (let n = 0; n < K; n++) {
      let m = 0, v = 0;
      for (let l = 0; l < symbols; l++) m += Math.abs(soft[l * 2 * K + n]) + Math.abs(soft[l * 2 * K + K + n]);
      m /= 2 * symbols;
      for (let l = 0; l < symbols; l++) v += (Math.abs(soft[l * 2 * K + n]) - m) ** 2 + (Math.abs(soft[l * 2 * K + K + n]) - m) ** 2;
      v /= 2 * symbols;
      this.amp[n] += alpha * (m - this.amp[n]);
      this.variance[n] += alpha * (v - this.variance[n]);
      signal += this.amp[n] ** 2; noise += this.variance[n];
    }
    this.snr = 10 * Math.log10(signal / (noise + 1e-20) + 1e-9);
    const floor = 0.1 * noise / K + 1e-20, w = new Float32Array(K);
    for (let n = 0; n < K; n++) w[n] = this.amp[n] / (this.variance[n] + floor);
    let mean = 0;
    for (let l = 0; l < symbols; l++) for (let n = 0; n < 2 * K; n++) mean += Math.abs(soft[l * 2 * K + n] *= w[n % K]);
    const g = 2 * K * symbols / (mean + 1e-20);
    for (let i = 0; i < symbols * 2 * K; i++) soft[i] = Math.max(-4, Math.min(4, soft[i] * g));
  }
  decodeFic(soft) {
    for (let c = 0; c < 4; c++) {
      const bits = viterbi(depuncture(soft, c * 2304, this.fic));
      for (let i = 0; i < 768; i++) bits[i] ^= this.ficPrbs[i];
      const bytes = packBytes(bits);
      for (let f = 0; f < 3; f++) {
        if (crcOk(bytes, f * 32, 30)) { this.fibOk++; this.ens.fib(bytes.subarray(f * 32, f * 32 + 30)); }
        else this.fibBad++;
      }
    }
  }
  decodeMsc(soft) {
    const s = this.ens.services[this.sid], c = s && this.ens.sub[s.sub];
    if (!c || !s.plus) return;
    const prof = eepProfile(c.option, c.level, c.size);
    if (!prof) return;
    const key = JSON.stringify(c), bits = c.size * 64;
    if (!this.cfg || this.cfg.key !== key) {
      this.cfg = { key, mask: punctureMask(prof.parts), prbs: prbs(24 * prof.bitrate) };
      this.hist = []; this.superframe.frames = [];
    }
    for (let cif = 0; cif < 4; cif++) {
      const from = 3 * 2 * K + cif * 18 * 2 * K + c.start * 64;
      this.hist.push(soft.slice(from, from + bits));
      if (this.hist.length < 16) continue;                   // time de-interleaver fills first
      const d = new Float32Array(bits);
      for (let i = 0; i < bits; i++) d[i] = this.hist[TI_MAP[i & 15]][i];
      this.hist.shift();
      const out = viterbi(depuncture(d, 0, this.cfg.mask));
      for (let i = 0; i < out.length; i++) out[i] ^= this.cfg.prbs[i];
      this.superframe.push(packBytes(out));
    }
  }
  takeAudio() {
    if (!this.out.left.length) return null;
    const join = list => { const a = new Float32Array(list.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of list) { a.set(x, o); o += x.length; } return a; };
    const r = { left: join(this.out.left), right: join(this.out.right), rate: this.out.rate };
    this.out = { left: [], right: [] };
    return r;
  }
  status() {
    const total = this.fibOk + this.fibBad, sf = this.superframe;
    const q = total ? this.fibOk / total : 0;
    this.fibOk = this.fibBad = 0;
    const units = sf.good + sf.bad, audio = units ? sf.good / units : null;
    sf.good = sf.bad = 0;
    return { snr: this.next >= 0 && this.snr !== null ? Math.round(this.snr * 10) / 10 : null, slips: this.slips, aacErrors: this.aacErrors, produced: this.produced, superframes: [units - 0, units ? Math.round(100 * audio) : 0], sync: this.next >= 0, ficQuality: q, audioQuality: audio, offsetHz: Math.round(this.offset * FS / TU),
             ensemble: this.ens.label, eid: this.ens.id, services: this.ens.list(), sid: this.sid, text: this.text, format: this.format };
  }
}
return { Receiver, Superframe, Aac, Label, Mot, Ensemble, rsCorrect, viterbi, punctureMask, eepProfile, prbs, crc16, audioConfig,
         PRS, FREQMAP, TI_MAP, FIC_PARTS, FS, TU, TG, TS, TNULL, TF, K };
})();
if (typeof module !== 'undefined') module.exports = DAB;
