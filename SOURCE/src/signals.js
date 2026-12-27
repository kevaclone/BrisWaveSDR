// Marine DSC, 433 MHz sensors and SSTV pictures. GPL-2.0-or-later.
// Sensor pulse timings and message layouts follow rtl_433 (github.com/merbanan/rtl_433, GPL-2.0-or-later).
const SIGNALS = (() => {
  const TAU = 2 * Math.PI;

  // ---------- marine Digital Selective Calling (ITU-R M.493), VHF channel 70 ----------
  const dscWord = v => { // 7 information bits, LSB first, then the count of zeros, MSB first
    const bits = []; let zeros = 0;
    for (let i = 0; i < 7; i++) { const b = (v >> i) & 1; bits.push(b); if (!b) zeros++; }
    bits.push((zeros >> 2) & 1, (zeros >> 1) & 1, zeros & 1);
    return bits;
  };
  const DSC_VALUE = new Map(Array.from({ length: 128 }, (_, v) => [parseInt(dscWord(v).join(''), 2), v]));
  const FORMAT = { 102: 'Area call', 112: 'DISTRESS ALERT', 114: 'Group call', 116: 'All ships call', 120: 'Individual call', 123: 'Automatic call' };
  const CATEGORY = { 100: 'routine', 108: 'safety', 110: 'URGENCY', 112: 'DISTRESS' };
  const NATURE = ['fire or explosion', 'flooding', 'collision', 'grounding', 'listing', 'sinking', 'disabled and adrift', 'undesignated', 'abandoning ship', 'piracy', 'man overboard', '', 'EPIRB'];
  const TELE = { 100: 'FM voice', 101: 'FM duplex', 103: 'polling', 104: 'unable to comply', 109: 'data', 110: 'distress acknowledgement', 112: 'distress relay', 118: 'test', 121: 'position request', 126: '' };
  const pair = v => String(v < 100 ? v : 0).padStart(2, '0');
  const digits = list => list.map(pair).join('');
  function dscPosition(d) {
    if (d.length < 10 || /^9+$/.test(d)) return {};
    const q = +d[0], lat = +d.slice(1, 3) + +d.slice(3, 5) / 60, lon = +d.slice(5, 8) + +d.slice(8, 10) / 60;
    if (q > 3 || lat > 90 || lon > 180) return {};
    return { lat: q >= 2 ? -lat : lat, lon: q % 2 ? -lon : lon };
  }
  function parseDsc(s) { // s: message symbols from the first format specifier to the end-of-sequence
    const format = s[0];
    if (!FORMAT[format]) return null;
    const m = { kind: FORMAT[format], format };
    let i = 2;
    const id = () => { const d = digits(s.slice(i, i + 5)); i += 5; return d.slice(0, 9); };
    if (format === 112) {
      m.from = id(); m.category = 'DISTRESS'; m.distress = true;
      m.detail = NATURE[s[i++] - 100] || 'distress';
      Object.assign(m, dscPosition(digits(s.slice(i, i + 5)))); i += 5;
      if (s[i] !== undefined && s[i] < 24 && s[i + 1] < 60) m.time = `${pair(s[i])}:${pair(s[i + 1])} UTC`;
      return m;
    }
    if (format !== 116) m.to = id();
    m.category = CATEGORY[s[i++]] || '';
    m.from = id();
    const t1 = s[i++], rest = s.slice(format === 116 || format === 120 || format === 114 ? i + 1 : i, -1);
    m.detail = TELE[t1] !== undefined ? TELE[t1] : 'command ' + t1;
    if (m.category === 'DISTRESS') { // relay or acknowledgement: the casualty's details follow
      m.distress = true;
      const r = s.slice(i, -1);
      if (r.length >= 11) { m.casualty = digits(r.slice(0, 5)).slice(0, 9); m.detail += `, ${NATURE[r[5] - 100] || 'distress'}`; Object.assign(m, dscPosition(digits(r.slice(6, 11)))); }
    } else if (rest.length >= 3 && rest[0] < 100) { // working frequency or channel
      const f = digits(rest.slice(0, 3));
      m.detail += f[0] === '9' ? `, channel ${+f.slice(-4)}` : f[0] < '4' ? `, ${+f / 10} kHz` : '';
    }
    return m;
  }
  class DscDemod { // input: FM-demodulated samples at 48 kS/s; 1200 baud, 1300 Hz = 1, 2100 Hz = 0
    constructor(on) {
      this.on = on; this.buf = new Float32Array(40); this.n = 0; this.last = -1e9; this.lastKey = '';
      this.tone = [1300, 2100].map(f => [0, 1].map(q => Float32Array.from({ length: 40 }, (_, i) => Math.cos(TAU * f * i / 48000 - q * Math.PI / 2))));
      this.rx = Array.from({ length: 8 }, () => ({ reg: [], slot: -1, syms: [], count: 0 }));
    }
    sample(v) {
      const n = this.n++; this.buf[n % 40] = v;
      if (n % 5) return;
      const e = this.tone.map(([c, s]) => {
        let a = 0, b = 0;
        for (let i = 0; i < 40; i++) { const x = this.buf[(n + 1 + i) % 40]; a += x * c[i]; b += x * s[i]; }
        return a * a + b * b;
      });
      this.bit(this.rx[(n / 5) % 8], e[0] > e[1] ? 1 : 0);
    }
    bit(r, b) {
      r.reg.push(b); if (r.reg.length > 40) r.reg.shift();
      const word = at => { let w = 0; for (let i = at; i < at + 10; i++) w = w << 1 | r.reg[i]; return DSC_VALUE.get(w); };
      if (r.slot < 0) { // phasing: 125, k, 125, k-1 with k counting down from 111
        if (r.reg.length < 40 || word(0) !== 125 || word(20) !== 125) return;
        const k = word(10), j = word(30);
        if (k >= 105 && k <= 111 && j === k - 1) { r.slot = 2 * (111 - j) + 2; r.syms = []; r.count = 0; }
        return;
      }
      if (++r.count < 10) return;
      r.count = 0;
      r.syms[r.slot] = word(30);
      const s = [];
      for (let i = 0; 17 + 2 * i <= r.slot; i++) {
        const v = r.syms[12 + 2 * i] !== undefined ? r.syms[12 + 2 * i] : r.syms[17 + 2 * i];
        if (v === undefined) { r.slot = -1; return; }
        s.push(v);
      }
      r.slot++;
      const end = s.length - 2, eos = s[end];
      if (end >= 9 && (eos === 117 || eos === 122 || eos === 127)) {
        const body = s.slice(1, end + 1), check = body.reduce((a, c) => a ^ c, 0);
        if (check === s[end + 1]) this.done(s.slice(0, end + 1));
        if (check === s[end + 1] || s.length > 40) r.slot = -1;
      } else if (s.length > 40) r.slot = -1;
    }
    done(syms) {
      const key = syms.join();
      if (key === this.lastKey && this.n - this.last < 4800) return;
      this.lastKey = key; this.last = this.n;
      const m = parseDsc(syms);
      if (m) this.on(m);
    }
  }

  // ---------- 433 MHz sensors ----------
  const crc8 = (b, n, poly, r) => { for (let i = 0; i < n; i++) { r ^= b[i]; for (let k = 0; k < 8; k++) r = (r & 0x80 ? (r << 1) ^ poly : r << 1) & 255; } return r; };
  const digestReflect = (b, n, gen, key) => {
    let sum = 0;
    for (let k = n - 1; k >= 0; k--) for (let i = 0; i < 8; i++) { if ((b[k] >> i) & 1) sum ^= key; key = key & 0x80 ? ((key << 1) ^ gen) & 255 : (key << 1) & 255; }
    return sum;
  };
  const digest = (b, n, gen, key) => {
    let sum = 0;
    for (let k = 0; k < n; k++) for (let i = 7; i >= 0; i--) { if ((b[k] >> i) & 1) sum ^= key; key = key & 1 ? (key >> 1) ^ gen : key >> 1; }
    return sum;
  };
  const pack = (bits, at, n) => { const out = new Uint8Array(Math.ceil(n / 8)); for (let i = 0; i < n; i++) if (bits[at + i]) out[i >> 3] |= 0x80 >> (i & 7); return out; };
  const temp = v => (v >= -50 && v <= 70 ? +v.toFixed(1) : undefined);
  const reading = (model, id, more) => (more.temperature === undefined && 'temperature' in more ? null : { model, id, ...more });
  // pulses: [on, off] pairs in microseconds. Returns rows of bits, split at long gaps or sync pulses.
  function rows(pulses, mode, short, long, gapLimit, sync) {
    const out = [[]];
    for (const [on, off] of pulses) {
      const row = out[out.length - 1];
      if (mode === 'pwm') {
        if (sync && on > (long + sync) / 2) { if (row.length) out.push([]); continue; }
        if (on > long * 1.4 || on < short * 0.5) { if (row.length) out.push([]); continue; }
        row.push(on < (short + long) / 2 ? 1 : 0);
        if (off > gapLimit) out.push([]);
      } else if (off > gapLimit || off < short * 0.5) out.push([]);
      else row.push(off < (short + long) / 2 ? 0 : 1);
    }
    return out.filter(r => r.length);
  }
  const repeated = (list, min, max, times) => {
    const seen = {};
    for (const r of list) if (r.length >= min && r.length <= max) { const k = r.slice(0, min).join(''); if ((seen[k] = (seen[k] || 0) + 1) >= times) return r; }
    return null;
  };
  const OOK = [
    function fineOffset(p) { // WH2, WH5 and relatives (also sold as Ecowitt, Telldus, TFA)
      for (const r of rows(p, 'pwm', 500, 1500, 2500)) {
        if (r.length < 47 || r.length > 56) continue;
        let at = 0; while (at < 9 && r[at]) at++;
        at = at >= 8 ? 8 : at === 7 ? 7 : -1;
        if (at < 0 || r.length < at + 40) continue;
        const b = pack(r, at, 40);
        if (crc8(b, 4, 0x31, 0) !== b[4] || b[0] >> 4 !== 4 || b[3] > 100) continue;
        const raw = (b[1] & 15) << 8 | b[2];
        return reading('Fine Offset WH2/WH5', (b[0] & 15) << 4 | b[1] >> 4, { temperature: temp(at === 7 && r.length === 47 ? (raw - 400) / 10 : (raw & 0x800 ? -(raw & 0x7ff) : raw) / 10), humidity: b[3] });
      }
    },
    function nexus(p) {
      const r = repeated(rows(p, 'ppm', 1000, 2000, 3000), 36, 37, 3);
      if (!r) return;
      const b = pack(r, 0, 36), raw = ((b[1] << 12 | b[2] << 4) << 16 >> 16) >> 4;
      if ((b[3] & 0xf0) !== 0xf0 || !b[0]) return;
      const hum = (b[3] & 15) << 4 | b[4] >> 4;
      return hum > 100 ? null : reading('Nexus-type thermometer', b[0], { channel: ((b[1] >> 4) & 3) + 1, temperature: temp(raw / 10), humidity: hum || undefined, battery: b[1] & 0x80 ? 'ok' : 'low' });
    },
    function prologue(p) {
      const r = repeated(rows(p, 'ppm', 2000, 4000, 7000), 36, 37, 3);
      if (!r) return;
      const b = pack(r, 0, 36), raw = ((b[2] << 8 | (b[3] & 0xf0)) << 16 >> 16) >> 4;
      if ((b[0] & 0xf0) !== 0x90 && (b[0] & 0xf0) !== 0x50) return;
      const hum = (b[3] & 15) << 4 | b[4] >> 4;
      return reading('Prologue thermometer', (b[0] & 15) << 4 | b[1] >> 4, { channel: (b[1] & 3) + 1, temperature: temp(raw / 10), humidity: hum <= 100 ? hum : undefined, battery: b[1] & 8 ? 'ok' : 'low' });
    },
    function lacrosse(p) { // TX141TH-Bv2
      for (const r of rows(p, 'pwm', 208, 417, 625, 833)) {
        if (r.length < 40 || r.length > 41) continue;
        const b = pack(r.map(x => 1 - x), 0, 40), t = ((b[1] & 15) << 8 | b[2]);
        if (digestReflect(b, 4, 0x31, 0xf4) !== b[4] || !b[0] || b[3] > 100) continue;
        return reading('LaCrosse TX141TH', b[0], { channel: ((b[1] >> 4) & 3) + 1, temperature: temp((t - 500) / 10), humidity: b[3], battery: b[1] & 0x80 ? 'low' : 'ok' });
      }
    },
    function acurite(p) { // Acurite 592TXR tower
      for (const r of rows(p, 'pwm', 220, 408, 500, 620)) {
        if (r.length < 56 || r.length > 57) continue;
        const b = pack(r.map(x => 1 - x), 0, 56);
        if ((b.slice(0, 6).reduce((a, c) => a + c, 0) & 255) !== b[6] || (b[2] & 0x3f) !== 4) continue;
        return reading('Acurite tower', (b[0] & 0x3f) << 8 | b[1], { temperature: temp(((b[4] & 0x7f) << 7 | (b[5] & 0x7f)) / 10 - 100), humidity: b[3] & 0x7f, battery: b[2] & 0x40 ? 'ok' : 'low' });
      }
    },
    function ambient(p) { // Ambient Weather F007TH, Manchester coded at 500 us per half bit
      const half = [];
      for (const [on, off] of p) {
        half.push(1); if (on > 750) half.push(1);
        half.push(0); if (off > 750) half.push(0);
      }
      for (const start of [0, 1]) for (const inv of [0, 1]) {
        const bits = [];
        for (let i = start; i + 1 < half.length; i += 2) bits.push(half[i] ^ inv); // a falling edge is a 1
        for (let at = 0; at + 56 <= bits.length; at++) {
          const head = bits.slice(at, at + 12).join('');
          if (head !== '000000010100' && head !== '111111010100') continue;
          const b = pack(bits, at + 8, 48);
          if ((digest(b, 5, 0x98, 0x3e) ^ 0x64) !== b[5] || b[4] > 100) continue;
          return reading('Ambient Weather F007TH', b[1], { channel: ((b[2] >> 4) & 7) + 1, temperature: temp(((((b[2] & 15) << 8 | b[3]) - 400) / 10 - 32) * 5 / 9), humidity: b[4], battery: b[2] & 0x80 ? 'low' : 'ok' });
        }
      }
    },
  ];
  function fsk(bits) { // Fine Offset / Ecowitt FSK family: AA 2D D4 then the message
    const s = bits.join(''), at = s.indexOf('101010100010110111010100');
    if (at < 0) return null;
    const n = Math.floor((bits.length - at - 24) / 8), b = pack(bits, at + 24, n * 8);
    const sum = k => b.slice(0, k).reduce((a, c) => a + c, 0) & 255;
    if (n >= 17 && b[0] === 0x24 && crc8(b, 16, 0x31, 0) === 0 && sum(16) === b[16]) { // WH24/WH65 weather station
      const t = (b[3] & 7) << 8 | b[4], wind = b[6] | (b[3] & 0x10) << 4;
      return reading('Weather station WH65', b[1], { temperature: temp((t - 400) / 10), humidity: b[5] <= 100 ? b[5] : undefined, wind: wind === 0x1ff ? undefined : +(wind / 8 * 0.51 * 3.6).toFixed(1), gust: b[7] === 0xff ? undefined : +(b[7] * 0.51 * 3.6).toFixed(1), direction: (b[2] | (b[3] & 0x80) << 1) % 360, rain: +((b[8] << 8 | b[9]) * 0.254).toFixed(1), battery: b[3] & 8 ? 'low' : 'ok' });
    }
    if (n >= 8 && (b[0] & 0xf0) >= 0xd0 && (b[0] & 0xf0) <= 0xe0 && sum(6) === b[6]) { // WH25, WH32B indoor sensor
      const t = (b[1] & 3) << 8 | b[2];
      return reading('Indoor sensor WH25/WH32', (b[0] & 15) << 4 | b[1] >> 4, { temperature: temp((t - 400) / 10), humidity: b[3], pressure: +((b[4] << 8 | b[5]) / 10).toFixed(1), battery: b[1] & 8 ? 'low' : 'ok' });
    }
    return null;
  }
  const FS433 = 240000, US = 1e6 / FS433;
  class SensorDemod { // input: complex samples at 240 kS/s
    constructor(on) {
      this.on = on; this.noise = 0.01; this.env = 0; this.high = false; this.run = 0; this.pulses = []; this.freq = [];
      this.pr = 1; this.pi = 0; this.peak = 0; this.n = 0; this.recent = new Map();
    }
    sample(a, b) {
      this.n++;
      this.env += (Math.hypot(a, b) - this.env) * 0.5;
      const f = Math.atan2(b * this.pr - a * this.pi, a * this.pr + b * this.pi); this.pr = a; this.pi = b;
      const on = this.env > Math.max(this.noise * (this.high ? 2.5 : 4), this.peak * (this.high ? 0.35 : 0.5), 0.004);
      if (!on && !this.pulses.length && !this.high) this.noise += (this.env - this.noise) * 0.0005;
      if (on) { this.peak = Math.max(this.peak * 0.9999, this.env); if (this.freq.length < 24000) this.freq.push(f); }
      if (on === this.high) {
        this.run++;
        if (!on && this.pulses.length && this.run * US > 12000) this.end();
        else if (on && this.run > FS433) { this.pulses = []; this.freq = []; this.noise = this.env; this.run = 0; } // a constant carrier
        return;
      }
      const us = this.run * US;
      if (this.high) this.pulses.push([us, 12000]);
      else if (this.pulses.length) this.pulses[this.pulses.length - 1][1] = us;
      this.high = on; this.run = 1;
      if (this.pulses.length > 2000) { this.pulses = []; this.freq = []; }
    }
    end() {
      const pulses = this.pulses, freq = this.freq;
      this.pulses = []; this.freq = []; this.peak = 0;
      let found = null;
      for (const decode of OOK) if ((found = decode(pulses))) break;
      // frequency-shift sensors are one long pulse whose frequency carries the data
      const long = pulses.reduce((a, p) => Math.max(a, p[0]), 0);
      if (!found && long > 3000) {
        const sorted = freq.slice().sort((x, y) => x - y), mid = (sorted[sorted.length * 0.1 | 0] + sorted[sorted.length * 0.9 | 0]) / 2;
        for (const width of [58, 56]) {
          const bits = []; let level = freq[0] > mid, run = 0;
          for (const f of freq) {
            if ((f > mid) === level) { run++; continue; }
            for (let k = Math.round(run * US / width); k > 0 && bits.length < 1000; k--) bits.push(level ? 1 : 0);
            level = !level; run = 1;
          }
          if ((found = fsk(bits)) || (found = fsk(bits.map(x => 1 - x)))) break;
        }
      }
      if (!found) {
        if (pulses.length < 20 && long < 3000) return;
        const typical = list => { const s = list.slice().sort((x, y) => x - y); return Math.round(s[s.length >> 1] / 10) * 10; };
        if (typical(pulses.map(p => p[0])) < 60) return; // clicks and noise, not a sensor
        found = { model: long > 3000 && pulses.length < 4 ? 'Unknown FSK device' : 'Unknown OOK device', id: '-', info: `${pulses.length} pulses, typical ${typical(pulses.map(p => p[0]))} µs on, ${typical(pulses.map(p => p[1]))} µs off` };
      }
      const key = JSON.stringify(found);
      if (this.n - (this.recent.get(key) ?? -1e9) < FS433) return; // sensors repeat each message
      this.recent.set(key, this.n);
      if (this.recent.size > 100) this.recent.delete(this.recent.keys().next().value);
      this.on(found);
    }
  }

  // ---------- slow-scan television ----------
  // Each mode: parts of one scan period in ms, after its sync pulse; a named part carries picture data.
  const SSTV = {
    95: { name: 'PD120', w: 640, h: 496, sync: 20, parts: [[20], [2.08], [121.6, 'y'], [121.6, 'ry'], [121.6, 'by'], [121.6, 'y2']] },
    96: { name: 'PD180', w: 640, h: 496, sync: 20, parts: [[20], [2.08], [183.04, 'y'], [183.04, 'ry'], [183.04, 'by'], [183.04, 'y2']] },
    44: { name: 'Martin M1', w: 320, h: 256, sync: 4.862, parts: [[4.862], [0.572], [146.432, 'g'], [0.572], [146.432, 'b'], [0.572], [146.432, 'r'], [0.572]] },
    // Scottie puts the sync pulse before the red scan, after one extra pulse at the very start
    60: { name: 'Scottie S1', w: 320, h: 256, sync: 9, syncAt: 279.48, lead: 9, parts: [[1.5], [138.24, 'g'], [1.5], [138.24, 'b'], [9], [1.5], [138.24, 'r']] },
    8: { name: 'Robot 36', w: 320, h: 240, sync: 9, parts: [[9], [3], [88, 'y'], [4.5, 'which'], [1.5], [44, 'c']] },
  };
  const RATE = 12000;
  class SstvDemod { // input: FM-demodulated samples at 48 kS/s
    constructor(on) {
      this.on = on; this.dec = 0; this.acc = 0; this.ph = 0;
      this.taps = Float32Array.from({ length: 31 }, (_, i) => { const t = i - 15, w = 0.54 - 0.46 * Math.cos(TAU * i / 30); return (t ? Math.sin(TAU * 1000 / RATE * t) / (Math.PI * t) : 2000 / RATE) * w; });
      this.zr = new Float32Array(62); this.zi = new Float32Array(62); this.k = 0; this.pr = 1; this.pi = 0;
      this.hz = new Float32Array(RATE * 4); this.n = 0; this.mode = null;
    }
    sample(v) {
      this.acc += v;
      if (++this.dec < 4) return;
      const x = this.acc / 4; this.dec = 0; this.acc = 0;
      // instantaneous audio frequency around 1900 Hz
      this.ph = (this.ph + TAU * 1900 / RATE) % TAU;
      const k = this.k;
      this.zr[k] = this.zr[k + 31] = x * Math.cos(this.ph); this.zi[k] = this.zi[k + 31] = -x * Math.sin(this.ph);
      this.k = (k + 1) % 31;
      let a = 0, b = 0;
      for (let j = 0, o = this.k; j < 31; j++, o++) { a += this.taps[j] * this.zr[o]; b += this.taps[j] * this.zi[o]; }
      const hz = 1900 + Math.atan2(b * this.pr - a * this.pi, a * this.pr + b * this.pi) * RATE / TAU;
      this.pr = a; this.pi = b;
      this.hz[this.n % this.hz.length] = hz;
      this.n++;
      if (this.mode) this.picture(); else if (this.n % 60 === 0) this.header();
    }
    mean(from, to) { let s = 0; const L = this.hz.length; for (let i = from; i < to; i++) s += this.hz[((i % L) + L) % L]; return s / (to - from); }
    // VIS header: 1900 Hz leader, 1200 start, eight 30 ms bits, 1200 stop
    header() {
      const ms = v => Math.round(v * RATE / 1000), end = this.n, start = end - ms(300);
      if (start < ms(250)) return;
      for (let slide = 0; slide < ms(5); slide += 12) {
        const s = start - slide, lead = this.mean(s - ms(200), s - ms(5)), off = lead - 1900; // tuning error shifts every tone alike
        if (Math.abs(off) > 150) continue;
        const bit = i => this.mean(s + ms(30 * i + 5), s + ms(30 * i + 25)) - off;
        if (Math.abs(bit(0) - 1200) > 60 || Math.abs(bit(9) - 1200) > 60) continue;
        let code = 0, ones = 0, ok = true;
        for (let i = 0; i < 8; i++) {
          const f = bit(i + 1), one = f < 1200;
          if (Math.abs(f - (one ? 1100 : 1300)) > 60) { ok = false; break; }
          if (one) { ones++; if (i < 7) code |= 1 << i; }
        }
        if (!ok || ones % 2 || !SSTV[code]) continue;
        this.begin(SSTV[code], s + ms(300), off);
        return;
      }
    }
    begin(mode, at, off) {
      const period = mode.parts.reduce((a, p) => a + p[0], 0);
      this.mode = mode; this.off = off; this.line = 0; this.chroma = {};
      this.period = period * RATE / 1000;
      this.next = at + (mode.lead || 0) * RATE / 1000; // where the next line's sync pulse starts
      this.on({ image: 'start', name: mode.name, w: mode.w, h: mode.h });
    }
    picture() {
      const mode = this.mode, ms = v => v * RATE / 1000;
      if (this.n < this.next + this.period + ms(12)) return;
      if (!this.line) {
        // The stop bit runs straight into the first sync pulse, so take the line start from where 1200 Hz ends.
        const lead = mode.syncAt ? 0 : ms(mode.sync);
        for (let t = Math.round(this.next + lead - ms(8)); t < this.next + lead + ms(12); t++)
          if (this.mean(t, t + 12) - this.off > 1350) { this.next = t + 6 - lead; break; }
      }
      // line up on the sync pulse
      const syncAt = this.next + ms(mode.syncAt || 0), w = Math.round(ms(mode.sync));
      let best = 1e9, shift = 0;
      for (let d = -Math.round(ms(6)); d <= Math.round(ms(6)); d += 3) {
        const s = Math.round(syncAt + d), e = this.mean(s, s + w) - this.off;
        const score = Math.abs(e - 1200) + Math.abs(d) * 0.05;
        if (score < best) { best = score; shift = d; }
      }
      if (best < 120 && this.line) this.next += shift * 0.4; // track drift gently
      let t = this.next;
      const scan = {};
      for (const [len, name] of mode.parts) {
        const span = ms(len);
        if (name === 'which') scan.which = this.mean(Math.round(t), Math.round(t + span)) - this.off;
        else if (name) {
          const out = new Float32Array(mode.w);
          for (let x = 0; x < mode.w; x++) {
            const a = Math.floor(t + x * span / mode.w), b = Math.max(a + 1, Math.floor(t + (x + 1) * span / mode.w));
            out[x] = Math.max(0, Math.min(255, (this.mean(a, b) - this.off - 1500) * 255 / 800));
          }
          scan[name] = out;
        }
        t += span;
      }
      this.output(mode, scan);
      this.next += this.period;
    }
    output(mode, s) {
      const w = mode.w, row = (y, f) => {
        const px = new Uint8ClampedArray(4 * w);
        for (let x = 0; x < w; x++) { const [r, g, b] = f(x); px[4 * x] = r; px[4 * x + 1] = g; px[4 * x + 2] = b; px[4 * x + 3] = 255; }
        this.on({ image: 'row', y, px });
      };
      const yuv = (y, ry, by) => [y + 1.402 * (ry - 128), y - 0.344 * (by - 128) - 0.714 * (ry - 128), y + 1.772 * (by - 128)];
      if (mode.name.startsWith('PD')) {
        row(this.line++, x => yuv(s.y[x], s.ry[x], s.by[x]));
        row(this.line++, x => yuv(s.y2[x], s.ry[x], s.by[x]));
      } else if (mode.name === 'Robot 36') {
        this.chroma[s.which > 1900 ? 'by' : 'ry'] = s.c;
        const at = i => (arr => (arr ? arr[i] : 128));
        row(this.line++, x => yuv(s.y[x], at(x)(this.chroma.ry), at(x)(this.chroma.by)));
      } else row(this.line++, x => [s.r[x], s.g[x], s.b[x]]);
      if (this.line >= mode.h) { this.mode = null; this.on({ image: 'end' }); }
    }
  }

  if (typeof DEC !== 'undefined') Object.assign(DEC.TYPES, {
    dsc: { rate: 960000, centre: f => f + 0.2e6, freqs: f => [f], def: 156.525e6, shifts: [-6000, 0, 6000], cut: 8000, fm: true, Demod: DscDemod },
    sensors: { rate: 960000, centre: f => f + 0.2e6, freqs: f => [f], def: 433.92e6, cut: 110000, out: 240000, iq: true, Demod: SensorDemod },
    sstv: { rate: 960000, centre: f => f + 0.2e6, freqs: f => [f], def: 145.8e6, cut: 9000, fm: true, stream: true, Demod: SstvDemod },
  });
  return { DscDemod, parseDsc, dscWord, SensorDemod, OOK, fsk, crc8, digest, digestReflect, SstvDemod, SSTV };
})();
if (typeof module !== 'undefined') module.exports = SIGNALS;
