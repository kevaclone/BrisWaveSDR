// Programme and signalling data heard alongside audio: RDS, CTCSS, DCS, 5-tone selcall and DTMF. GPL-2.0-or-later.
const EXTRAS = (() => {
  // ---------- RDS ----------
  const PTY = ['', 'News', 'Current affairs', 'Information', 'Sport', 'Education', 'Drama', 'Culture', 'Science', 'Varied', 'Pop music', 'Rock music',
    'Easy listening', 'Light classical', 'Serious classical', 'Other music', 'Weather', 'Finance', "Children's", 'Social affairs', 'Religion',
    'Phone-in', 'Travel', 'Leisure', 'Jazz', 'Country', 'National music', 'Oldies', 'Folk', 'Documentary', 'Alarm test', 'Alarm'];
  const OFFSET = { A: 0x0fc, B: 0x198, C: 0x168, c: 0x350, D: 0x1b4 };
  const crc10 = d => { let r = d << 10; for (let i = 25; i >= 10; i--) if (r & (1 << i)) r ^= 0x5b9 << (i - 10); return r; };
  class RdsBlocks { // bit stream -> groups
    constructor(on) { this.on = on; this.reg = 0; this.n = -1; this.block = 0; this.g = [0, 0, 0, 0]; this.ok = [false, false, false, false]; }
    bit(b) {
      this.reg = ((this.reg << 1) | b) & 0x3ffffff;
      const data = this.reg >> 10, syn = crc10(data) ^ (this.reg & 0x3ff);
      if (this.n < 0) { if (syn === OFFSET.A) { this.g[0] = data; this.ok = [true, false, false, false]; this.block = 1; this.n = 0; } return; }
      if (++this.n < 26) return;
      this.n = 0;
      const k = this.block;
      this.ok[k] = k === 2 ? syn === OFFSET.C || syn === OFFSET.c : syn === OFFSET['ABCD'[k]];
      this.g[k] = data;
      if (++this.block < 4) return;
      this.block = 0;
      if (this.ok[1]) this.on(this.g.slice(), this.ok.slice());
      if (!this.ok[0] && !this.ok[1]) this.n = -1; // lost
    }
  }
  const chr = c => (c >= 32 && c < 127 ? String.fromCharCode(c) : ' ');
  class Rds {
    constructor(on) { this.on = on; this.reset(); }
    reset() {
      this.info = { ps: '', rt: '', pty: '', pi: '' }; this.ps = []; this.rt = []; this.flag = -1; this.pis = new Map(); this.sent = '';
      this.re = 0; this.im = 0; this.slot = -1; this.slots = []; this.sq = [0, 0]; this.fir = null;
      this.decoders = Array.from({ length: 8 }, () => ({ last: 0, blocks: new RdsBlocks((g, ok) => this.group(g, ok)) }));
    }
    // mpx: FM demodulator output, phase: pilot phase in radians for the same sample
    process(mpx, phase, fs, lowpass) {
      if (!this.fir || this.fs !== fs) {
        this.fs = fs; this.d = Math.max(1, Math.round(fs / 32000)); this.fir = lowpass(193, 2800, fs);
        this.hr = new Float32Array(386); this.hi = new Float32Array(386); this.k = 0; this.n = 0; this.turns = 0; this.lastPhase = 0;
      }
      const h = this.fir;
      for (let i = 0; i < mpx.length; i++) {
        const p = phase[i];
        if (p < this.lastPhase - 3) this.turns = (this.turns + 1) % 16000;
        this.lastPhase = p;
        const k = this.k;
        this.hr[k] = this.hr[k + 193] = mpx[i] * Math.cos(3 * p); this.hi[k] = this.hi[k + 193] = -mpx[i] * Math.sin(3 * p);
        this.k = (k + 1) % 193;
        if (++this.n < this.d) continue;
        this.n = 0;
        let a = 0, b = 0;
        for (let j = 0, o = this.k; j < 193; j++, o++) { a += h[j] * this.hr[o]; b += h[j] * this.hi[o]; }
        // one bit lasts 16 pilot cycles, so the pilot gives the bit clock for free
        const slot = this.turns + (p < 0 ? p + 2 * Math.PI : p) / (2 * Math.PI) | 0;
        if (slot !== this.slot) { if (this.slot >= 0) this.push(); this.slot = slot; this.re = 0; this.im = 0; }
        this.re += a; this.im += b;
      }
    }
    push() {
      const s = this.slots;
      s.push([this.re, this.im]);
      if (s.length > 16) s.shift();
      this.count = (this.count || 0) + 1;
      if (s.length < 16 || this.count % 2) return;
      let a = 0, b = 0;
      for (let i = 0; i < 16; i++) { const w = i < 8 ? 1 : -1; a += w * s[i][0]; b += w * s[i][1]; }
      const which = (this.count / 2) % 8;
      // carrier phase from the squared symbols (BPSK)
      this.sq[0] += 0.004 * (a * a - b * b - this.sq[0]); this.sq[1] += 0.004 * (2 * a * b - this.sq[1]);
      let th = Math.atan2(this.sq[1], this.sq[0]) / 2;
      if (this.th !== undefined && Math.cos(th - this.th) < 0) th += Math.PI; // keep it from flipping
      this.th = th;
      const bit = a * Math.cos(th) + b * Math.sin(th) > 0 ? 1 : 0, d = this.decoders[which];
      d.blocks.bit(bit ^ d.last);
      d.last = bit;
    }
    group(g, ok) {
      const [pi, b, c, d] = g, info = this.info;
      if (ok[0]) {
        this.pis.set(pi, (this.pis.get(pi) || 0) + 1);
        if (this.pis.get(pi) > 1) info.pi = pi.toString(16).toUpperCase().padStart(4, '0');
      }
      if (!info.pi) return;
      const type = b >> 12, verB = (b >> 11) & 1;
      info.pty = PTY[(b >> 5) & 31];
      if (type === 0 && ok[3]) {
        const at = b & 3;
        this.ps[at] = chr(d >> 8) + chr(d & 255);
        if ([0, 1, 2, 3].every(i => this.ps[i] !== undefined)) info.ps = this.ps.join('').trim();
      } else if (type === 2 && ok[3] && (verB || ok[2])) {
        const flag = (b >> 4) & 1, at = b & 15, size = verB ? 2 : 4;
        if (flag !== this.flag) { this.rt = []; this.flag = flag; }
        const codes = verB ? [d >> 8, d & 255] : [c >> 8, c & 255, d >> 8, d & 255];
        this.rt[at] = codes.map(x => (x === 13 ? '\r' : chr(x))).join('');
        // complete when an end marker or all sixteen segments have arrived without gaps
        let t = '';
        for (let i = 0; i < 16; i++) {
          if (this.rt[i] === undefined) break;
          t += this.rt[i];
          if (t.includes('\r') || i === 15 || (i === at && /\s{4}$/.test(this.rt[i]) && size)) { info.rt = t.split('\r')[0].trim(); break; }
        }
      }
      const now = JSON.stringify(info);
      if (now !== this.sent) { this.sent = now; this.on({ ...info }); }
    }
  }

  // ---------- sub-audible tones ----------
  const CTCSS = [67, 69.3, 71.9, 74.4, 77, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8, 97.4, 100, 103.5, 107.2, 110.9, 114.8, 118.8, 123, 127.3, 131.8, 136.5, 141.3, 146.2,
    151.4, 156.7, 159.8, 162.2, 165.5, 167.9, 171.3, 173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6, 199.5, 203.5, 206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1];
  const DCS_CODES = ('023 025 026 031 032 036 043 047 051 053 054 065 071 072 073 074 114 115 116 122 125 131 132 134 143 145 152 155 156 162 165 172 174 ' +
    '205 212 223 225 226 243 244 245 246 251 252 255 261 263 265 266 271 274 306 311 315 325 331 332 343 346 351 356 364 365 371 ' +
    '411 412 413 423 431 432 445 446 452 454 455 462 464 465 466 503 506 516 523 526 532 546 565 606 612 624 627 631 632 654 662 664 703 712 723 731 732 734 743 754').split(' ');
  // Golay (23,12): 9 code bits, the fixed bits 100, then 11 parity bits
  function dcsWord(code) {
    const data = 0x800 | parseInt(code, 8);
    let r = data;
    for (let i = 0; i < 12; i++) r = r & 1 ? (r ^ 0xc75) >> 1 : r >> 1;
    return data | r << 12;
  }
  const DCS = new Map();
  for (const code of DCS_CODES) {
    const w = dcsWord(code);
    for (let i = 0; i < 23; i++) { const rot = ((w >> i) | (w << (23 - i))) & 0x7fffff; if (!DCS.has(rot)) DCS.set(rot, code); }
  }
  const SELCALL = [
    { name: 'CCIR', ms: 100, f: [1981, 1124, 1197, 1275, 1358, 1446, 1540, 1640, 1747, 1860, 2110] },
    { name: 'ZVEI', ms: 70, f: [2400, 1060, 1160, 1270, 1400, 1530, 1670, 1830, 2000, 2200, 2600] },
  ];
  const DTMF = [[697, 770, 852, 941], [1209, 1336, 1477, 1633]], KEYS = ['123A', '456B', '789C', '*0#D'];
  function goertzel(x, f, fs) {
    const c = 2 * Math.cos(2 * Math.PI * f / fs);
    let a = 0, b = 0;
    for (let i = 0; i < x.length; i++) { const t = x[i] + c * a - b; b = a; a = t; }
    return (a * a + b * b - c * a * b) * 2 / x.length; // comparable with the sum of x squared
  }
  class Tones {
    constructor(on) { this.on = on; this.reset(); }
    reset() {
      this.fs = 0; this.low = []; this.lp = [0, 0]; this.dn = 0; this.sum8 = 0; this.n8 = 0; this.hop = []; this.win = [];
      this.tone = ''; this.ct = 0; this.ctHits = ''; this.dcsAt = 0; this.dcsClock = 0;
      this.dcs = Array.from({ length: 4 }, (_, i) => ({ phase: i / 4, reg: 0, seen: '', count: 0, bits: 0 }));
      this.sel = SELCALL.map(s => ({ ...s, digits: '', cur: -1, len: 0, quiet: 0 }));
      this.key = ''; this.keys = ''; this.keyRun = 0; this.keyQuiet = 0; this.mean = 0;
    }
    // audio: unfiltered FM demodulator output
    process(audio, fs) {
      if (fs !== this.fs) { this.reset(); this.fs = fs; this.d = Math.round(fs / 2000); this.hopLen = Math.round(fs / 8000); this.k = 1 - Math.exp(-2 * Math.PI * 300 / fs); }
      const lowRate = this.fs / this.d;
      for (let i = 0; i < audio.length; i++) {
        const x = audio[i], lp = this.lp;
        lp[0] += this.k * (x - lp[0]); lp[1] += this.k * (lp[0] - lp[1]);
        if (++this.dn === this.d) { this.dn = 0; this.lowSample(lp[1], lowRate); }
      }
      // 8 kS/s stream for the audible tones
      for (let i = 0; i < audio.length; i++) {
        this.sum8 += audio[i]; this.n8++;
        if (this.n8 >= this.hopLen) { this.hop.push(this.sum8 / this.n8); this.sum8 = 0; this.n8 = 0; if (this.hop.length === 80) this.audible(fs / this.hopLen); }
      }
    }
    lowSample(v, rate) {
      this.mean += (v - this.mean) * 0.004;
      const x = v - this.mean;
      this.low.push(x);
      // DCS: 134.4 bit/s, sampled at four different phases
      for (const d of this.dcs) {
        d.phase += 134.4 / rate;
        if (d.phase < 1) continue;
        d.phase -= 1;
        d.reg = (d.reg >>> 1) | (x > 0 ? 1 << 22 : 0);
        const code = DCS.get(d.reg);
        d.bits++;
        if (code) {
          d.count = code === d.seen && d.bits <= 24 ? d.count + 1 : 1;
          d.seen = code; d.bits = 0;
          if (d.count >= 24) this.report('DCS ' + code); // a full word of consistent rotations
        }
      }
      if (this.low.length >= rate * 0.6) {
        const b = this.low.splice(0);
        let total = 0; for (const s of b) total += s * s;
        let best = 0, tone = 0;
        for (const f of CTCSS) { const p = goertzel(b, f, rate); if (p > best) { best = p; tone = f; } }
        const hit = total > 1e-7 * b.length && best > 0.6 * total ? tone : 0;
        if (hit && hit === this.ctHits) this.report('CTCSS ' + hit.toFixed(1) + ' Hz');
        this.ctHits = hit;
      }
    }
    report(text) { if (text !== this.tone) { this.tone = text; this.on({ tone: text }); } }
    audible(rate) {
      const hop = this.hop.splice(0);              // 10 ms
      this.win.push(...hop);
      if (this.win.length < 240) return;
      this.win.splice(0, this.win.length - 240);   // 30 ms window
      const w = this.win;
      let total = 0; for (const s of w) total += s * s;
      const loud = total > 1e-4 * w.length;
      for (const s of this.sel) {
        let best = 0, at = -1;
        if (loud) s.f.forEach((f, i) => { const p = goertzel(w, f, rate); if (p > best) { best = p; at = i; } });
        if (best < 0.65 * total) at = -1;
        if (at >= 0) {
          if (at === s.cur) s.len++; else { this.digit(s); s.cur = at; s.len = 1; }
          s.quiet = 0;
        } else {
          this.digit(s); s.cur = -1; s.len = 0;
          if (++s.quiet === 8) { if (s.digits.length >= 5) this.on({ call: `${s.name} ${s.digits}` }); s.digits = ''; }
        }
      }
      let row = -1, col = -1, pr = 0, pc = 0;
      if (loud) {
        DTMF[0].forEach((f, i) => { const p = goertzel(w, f, rate); if (p > pr) { pr = p; row = i; } });
        DTMF[1].forEach((f, i) => { const p = goertzel(w, f, rate); if (p > pc) { pc = p; col = i; } });
      }
      const key = pr + pc > 0.7 * total && pr > 0.15 * total && pc > 0.15 * total ? KEYS[row][col] : '';
      if (key && key === this.key) { if (++this.keyRun === 3) this.keys += key; this.keyQuiet = 0; }
      else {
        this.keyRun = 0;
        if (!key && ++this.keyQuiet === 150) { if (this.keys.length) this.on({ call: 'DTMF ' + this.keys }); this.keys = ''; }
      }
      this.key = key;
    }
    digit(s) {
      // a tone counts when it lasted most of the standard duration
      const n = s.len * 10;
      if (s.cur >= 0 && n >= s.ms * 0.5 && n <= s.ms * 1.8) {
        const last = s.digits.slice(-1);
        s.digits += s.cur === 10 ? last : String(s.cur);
        if (s.digits.length > 12) s.digits = s.digits.slice(-12);
      }
    }
  }
  return { Rds, RdsBlocks, Tones, crc10, OFFSET, dcsWord, CTCSS, DCS_CODES, SELCALL };
})();
if (typeof module !== 'undefined') module.exports = EXTRAS;
