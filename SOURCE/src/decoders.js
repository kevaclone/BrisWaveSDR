// BrisWave data decoders: ADS-B, AIS, APRS, ACARS and RS41 weather balloons. GPL-2.0-or-later.
// The ACARS MSK demodulator follows acarsdec (T. Leconte, LGPL); RS41 framing follows rs1729's notes.
const DEC = (() => {
  const TAU = 2 * Math.PI;

  // ---------- shared front end ----------
  function firTaps(cut, n) { // cut as a fraction of the input rate
    const h = new Float32Array(n); let sum = 0;
    for (let i = 0; i < n; i++) {
      const t = i - (n - 1) / 2, w = 0.54 - 0.46 * Math.cos(TAU * i / (n - 1));
      h[i] = (t ? Math.sin(TAU * cut * t) / (Math.PI * t) : 2 * cut) * w; sum += h[i];
    }
    for (let i = 0; i < n; i++) h[i] /= sum;
    return h;
  }
  // Mixes one channel down to 0 Hz and decimates it.
  class Channel {
    constructor(fs, offset, decim, cut) {
      this.h = firTaps(cut / fs, decim * 8); this.d = decim; this.n = 0; this.p = 0; this.k = 0;
      this.step = -TAU * offset / fs;
      this.re = new Float32Array(this.h.length * 2); this.im = new Float32Array(this.h.length * 2);
    }
    push(iq, out) {
      const { h, re, im } = this, L = h.length;
      let c = Math.cos(this.p), s = Math.sin(this.p);
      const cs = Math.cos(this.step), ss = Math.sin(this.step);
      for (let i = 0; i < iq.length; i += 2) {
        const x = (iq[i] - 127.4) / 128, y = (iq[i + 1] - 127.4) / 128, k = this.k;
        re[k] = re[k + L] = x * c - y * s; im[k] = im[k + L] = x * s + y * c;
        this.k = (k + 1) % L;
        const t = c * cs - s * ss; s = c * ss + s * cs; c = t;
        if (++this.n === this.d) {
          this.n = 0;
          let a = 0, b = 0;
          for (let j = 0, o = this.k; j < L; j++, o++) { a += h[j] * re[o]; b += h[j] * im[o]; }
          out(a, b);
        }
      }
      this.p = (this.p + this.step * (iq.length / 2)) % TAU;
    }
  }
  const fmDemod = () => { let a = 1, b = 0; return (x, y) => { const v = Math.atan2(y * a - x * b, x * a + y * b); a = x; b = y; return v; }; };

  // ---------- HDLC (AIS and APRS) ----------
  const crcX25 = bytes => {
    let c = 0xffff;
    for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0x8408 : c >>> 1; }
    return c;
  };
  class Hdlc {
    constructor(onFrame) { this.on = onFrame; this.last = 0; this.ones = 0; this.bits = []; }
    bit(level) { // NRZI: no change = 1
      const b = level === this.last ? 1 : 0; this.last = level;
      if (b) { this.ones++; if (this.ones > 6) { this.bits.length = 0; this.dead = true; } else this.bits.push(1); return; }
      if (this.ones === 6) { this.flag(); this.bits.length = 0; this.closed = true; } else if (this.ones !== 5) this.bits.push(0);
      this.ones = 0;
      if (this.bits.length > 3000) this.bits.length = 0;
    }
    flag() {
      const n = this.bits.length - 7; // the flag's own 0111111 is at the end
      if (n < 80 || n % 8) return;
      const f = new Uint8Array(n / 8);
      for (let i = 0; i < n; i++) f[i >> 3] |= this.bits[i] << (i & 7);
      if (crcX25(f) === 0xf0b8) this.on(f.subarray(0, f.length - 2));
    }
  }
  // Several decoders at different sampling instants replace clock recovery; repeats are dropped.
  function dedupe(on) {
    const seen = new Map(); let now = 0;
    const f = frame => {
      const k = String.fromCharCode(...frame), t = seen.get(k);
      seen.set(k, now);
      if (seen.size > 200) seen.delete(seen.keys().next().value);
      if (t === undefined || now - t > f.window) on(frame);
    };
    f.tick = () => now++; f.window = 4800;
    return f;
  }

  // ---------- AIS ----------
  // Each burst is found by its training sequence and start flag, which also give the slicing level,
  // so tuning error does not matter.
  // the training bits may end in 0 or in 1 before the flag
  const AIS_SYNC = ['010101010101010101111110', '101010101010101001111110'].map(bits => {
    let l = 1; const t = [...bits].map(c => (c === '1' ? l : (l = -l)));
    const mean = t.reduce((a, c) => a + c) / t.length, d = t.map(v => v - mean);
    return { t, d, norm: d.reduce((a, v) => a + v * v, 0) };
  });
  class AisDemod { // input: FM-demodulated samples at 48 kS/s
    constructor(on) {
      this.on = on; this.raw = new Float32Array(5); this.sum = 0; this.ring = new Float32Array(1024); this.n = 0;
      this.best = 0; this.at = 0; this.readers = [];
    }
    sample(v) {
      const n = this.n++;
      this.sum += v - this.raw[n % 5]; this.raw[n % 5] = v;
      const x = this.sum / 5; this.ring[n & 1023] = x;
      for (let i = this.readers.length - 1; i >= 0; i--) {
        const r = this.readers[i];
        if (n !== r.next) continue;
        r.next += 5;
        const level = x > r.thr ? 1 : 0;
        r.thr += (x - (level ? r.thr + r.amp : r.thr - r.amp)) * 0.02;
        r.hdlc.bit(level);
        if (r.hdlc.closed || r.hdlc.dead || ++r.count > 1300) this.readers.splice(i, 1);
      }
      if (n < 128) return;
      const ring = this.ring, w = this.window || (this.window = new Float32Array(24));
      let mean = 0; for (let k = 0; k < 24; k++) mean += w[k] = ring[(n - (23 - k) * 5) & 1023];
      mean /= 24;
      let e = 0; for (let k = 0; k < 24; k++) e += (w[k] - mean) ** 2;
      for (const sync of AIS_SYNC) {
        let c = 0; for (let k = 0; k < 24; k++) c += w[k] * sync.d[k];
        const q = Math.abs(c) / Math.sqrt(sync.norm * e + 1e-12);
        if (q > 0.6 && q > this.best) { this.best = q; this.at = n; this.sign = Math.sign(c); this.sync = sync.t; }
      }
      if (this.best && n - this.at >= 3) this.start();
    }
    start() {
      this.best = 0;
      const L = 24;
      for (const shift of [-1, 0, 1]) {
        let hi = 0, lo = 0, h = 0, l = 0, last = 0;
        for (let k = 0; k < L; k++) {
          const v = this.ring[(this.at + shift - (L - 1 - k) * 5) & 1023];
          if (this.sync[k] * this.sign > 0) { hi += v; h++; } else { lo += v; l++; }
          last = v;
        }
        const thr = (hi / h + lo / l) / 2, hdlc = new Hdlc(this.on);
        hdlc.last = last > thr ? 1 : 0;
        this.readers.push({ next: this.at + shift + 5, thr, amp: (hi / h - lo / l) / 2, hdlc, count: 0 });
      }
      if (this.readers.length > 60) this.readers.splice(0, this.readers.length - 60);
    }
  }
  const SIXBIT = '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !"#$%&\'()*+,-./0123456789:;<=>?';
  function parseAis(f) {
    const len = f.length * 8;
    const u = (at, n) => { let v = 0; for (let i = at; i < at + n; i++) v = v * 2 + ((f[i >> 3] >> (7 - (i & 7))) & 1); return v; };
    const s = (at, n) => { const v = u(at, n); return v >= 2 ** (n - 1) ? v - 2 ** n : v; };
    const str = (at, n) => { let t = ''; for (let i = 0; i < n && at + i * 6 + 6 <= len; i++) t += SIXBIT[u(at + i * 6, 6)]; return t.replace(/@.*$/, '').trim(); };
    if (len < 38) return null;
    const type = u(0, 6), size = { 1: 168, 2: 168, 3: 168, 4: 168, 5: 424, 9: 168, 11: 168, 18: 168, 19: 312, 27: 96 }[type];
    if (type < 1 || type > 27 || (size && (len < size || len > size + 8))) return null;
    const m = { type: u(0, 6), mmsi: String(u(8, 30)).padStart(9, '0') };
    const pos = (lonAt, latAt) => {
      const lon = s(lonAt, 28) / 600000, lat = s(latAt, 27) / 600000;
      if (Math.abs(lon) <= 180 && Math.abs(lat) <= 90) { m.lat = lat; m.lon = lon; }
    };
    const motion = (sogAt, cogAt) => {
      const sog = u(sogAt, 10), cog = u(cogAt, 12);
      if (sog < 1023) m.speed = sog / 10;
      if (cog < 3600) m.course = cog / 10;
    };
    const t = m.type;
    if (t >= 1 && t <= 3 && len >= 143) { m.kind = 'Ship (class A)'; m.status = NAV[u(38, 4)]; motion(50, 116); pos(61, 89); }
    else if (t === 4 && len >= 134) { m.kind = 'Base station'; pos(79, 107); }
    else if (t === 5 && len >= 420) { m.kind = 'Ship (class A)'; m.callsign = str(70, 7); m.name = str(112, 20); m.shipType = shipType(u(232, 8)); m.destination = str(302, 20); }
    else if (t === 9 && len >= 143) { m.kind = 'SAR aircraft'; m.speed = u(50, 10); m.course = u(116, 12) / 10; m.alt = u(38, 12); pos(61, 89); }
    else if (t === 18 && len >= 139) { m.kind = 'Vessel (class B)'; motion(46, 112); pos(57, 85); }
    else if (t === 19 && len >= 271) { m.kind = 'Vessel (class B)'; motion(46, 112); pos(57, 85); m.name = str(143, 20); m.shipType = shipType(u(263, 8)); }
    else if (t === 21 && len >= 219) { m.kind = 'Navigation aid'; m.name = str(43, 20); pos(164, 192); }
    else if (t === 24 && len >= 160) {
      m.kind = 'Vessel (class B)';
      if (u(38, 2) === 0) m.name = str(40, 20); else { m.shipType = shipType(u(40, 8)); m.callsign = str(90, 7); }
    }
    else if (t === 8 && len >= 360 && u(40, 10) === 1 && u(50, 6) === 31) weather();
    else if (t === 12 && len >= 78) m.text = str(72, Math.floor((len - 72) / 6));
    else if (t === 14 && len >= 46) m.text = str(40, Math.floor((len - 40) / 6));
    else m.other = t; // no kind, so it cannot overwrite what is already known about this station
    // emergency beacons identify themselves by the start of their MMSI
    const beacon = { 970: 'Search and rescue beacon (SART)', 972: 'Man overboard beacon', 974: 'Emergency beacon (EPIRB)' }[m.mmsi.slice(0, 3)];
    if (beacon) { m.kind = beacon; m.distress = true; delete m.shipType; }
    return m;

    function weather() { // IMO meteorological and hydrological report
      const lon = s(56, 25) / 60000, lat = s(81, 24) / 60000, r = [];
      if (Math.abs(lon) <= 180 && Math.abs(lat) <= 90) { m.lat = lat; m.lon = lon; }
      const wind = u(122, 7), gust = u(129, 7), from = u(136, 9), air = s(154, 11), hum = u(165, 7), hpa = u(182, 9);
      const level = u(201, 12), current = u(215, 8), set = u(223, 9), wave = u(276, 8), period = u(284, 6), swell = u(299, 8), water = s(326, 10);
      if (wind < 127) r.push(`wind ${wind} kt${from < 360 ? ' from ' + from + '°' : ''}${gust < 127 ? ', gusts ' + gust : ''}`);
      if (air >= -600 && air <= 600) r.push(`air ${(air / 10).toFixed(1)} °C`);
      if (hum <= 100) r.push(`humidity ${hum}%`);
      if (hpa <= 402) r.push(`${hpa + 799} hPa`);
      if (level <= 4000) r.push(`water level ${(level / 100 - 10).toFixed(2)} m`);
      if (current < 252) r.push(`current ${(current / 10).toFixed(1)} kt${set < 360 ? ' to ' + set + '°' : ''}`);
      if (wave < 252) r.push(`waves ${(wave / 10).toFixed(1)} m${period < 61 ? ' every ' + period + ' s' : ''}`);
      if (swell < 252) r.push(`swell ${(swell / 10).toFixed(1)} m`);
      if (water >= -100 && water <= 500) r.push(`sea ${(water / 10).toFixed(1)} °C`);
      m.weather = r.join(', ');
    }
  }
  const NAV = ['under way', 'at anchor', 'not under command', 'restricted', 'constrained by draught', 'moored', 'aground', 'fishing', 'sailing'];
  function shipType(n) {
    const one = { 30: 'Fishing', 31: 'Towing', 32: 'Towing', 33: 'Dredger', 34: 'Diving ops', 35: 'Military', 36: 'Sailing', 37: 'Pleasure craft', 50: 'Pilot', 51: 'Search and rescue', 52: 'Tug', 53: 'Port tender', 55: 'Law enforcement' };
    return one[n] || { 4: 'High-speed craft', 6: 'Passenger', 7: 'Cargo', 8: 'Tanker' }[Math.floor(n / 10)] || '';
  }

  // ---------- APRS ----------
  class AprsDemod { // input: FM-demodulated samples at 48 kS/s
    constructor(on) {
      this.emit = dedupe(on); this.emit.window = 24000;
      this.gains = [0.5, 1, 2];
      this.h = this.gains.map(() => Array.from({ length: 8 }, () => new Hdlc(this.emit)));
      this.buf = new Float32Array(40); this.n = 0;
      this.tone = [1200, 2200].map(f => [0, 1].map(q => Float32Array.from({ length: 40 }, (_, i) => Math.cos(TAU * f * i / 48000 - q * Math.PI / 2))));
    }
    sample(v) {
      this.emit.tick();
      const n = this.n++; this.buf[n % 40] = v;
      if (n % 5) return;
      const e = this.tone.map(([c, s]) => {
        let a = 0, b = 0;
        for (let i = 0; i < 40; i++) { const x = this.buf[(n + 1 + i) % 40]; a += x * c[i]; b += x * s[i]; }
        return Math.hypot(a, b);
      });
      const phase = (n / 5) % 8;
      this.gains.forEach((g, i) => this.h[i][phase].bit(e[0] > e[1] * g ? 1 : 0));
    }
  }
  function parseAx25(f) {
    const addr = [];
    let i = 0;
    while (i + 7 <= f.length && addr.length < 10) {
      let c = '';
      for (let k = 0; k < 6; k++) c += String.fromCharCode(f[i + k] >> 1);
      const ssid = (f[i + 6] >> 1) & 15;
      addr.push({ raw: c, call: c.trim() + (ssid ? '-' + ssid : ''), used: f[i + 6] & 0x80 });
      i += 7;
      if (f[i - 1] & 1) break;
    }
    if (addr.length < 2 || f[i] !== 0x03) return null;
    const info = String.fromCharCode(...f.subarray(i + 2));
    const m = { from: addr[1].call, to: addr[0].call, via: addr.slice(2).map(a => a.call + (a.used ? '*' : '')).join(','), info };
    Object.assign(m, aprsPosition(info, addr[0].raw));
    return m;
  }
  function aprsPosition(info, dest) {
    let t = info, type = t[0];
    if (type === '`' || type === '\'') return micE(info, dest);
    if (type === '!' || type === '=') t = t.slice(1);
    else if (type === '/' || type === '@') t = t.slice(8);
    else if (type === ';') t = t.slice(18);
    else return {};
    const name = type === ';' ? { object: info.slice(1, 10).trim() } : {};
    let m = /^(\d\d)([\d ]{2}\.[\d ]{2})([NS])(.)(\d{3})([\d ]{2}\.[\d ]{2})([EW])(.)(.*)$/s.exec(t);
    if (m) {
      const min = s => parseFloat(s.replace(/ /g, '0')) / 60;
      return { ...name, lat: (+m[1] + min(m[2])) * (m[3] === 'S' ? -1 : 1), lon: (+m[5] + min(m[6])) * (m[7] === 'W' ? -1 : 1), comment: m[9] };
    }
    if (t.length >= 13 && /^[\/\\A-Za-j]/.test(t)) { // compressed
      const b91 = s => [...s].reduce((v, c) => v * 91 + c.charCodeAt(0) - 33, 0);
      const lat = 90 - b91(t.slice(1, 5)) / 380926, lon = -180 + b91(t.slice(5, 9)) / 190463;
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { ...name, lat, lon, comment: t.slice(13) };
    }
    return {};
  }
  function micE(info, dest) {
    if (info.length < 9) return {};
    let digits = '';
    for (const c of dest) {
      if (c >= '0' && c <= '9') digits += c;
      else if (c >= 'A' && c <= 'J') digits += c.charCodeAt(0) - 65;
      else if (c >= 'P' && c <= 'Y') digits += c.charCodeAt(0) - 80;
      else if ('KLZ'.includes(c)) digits += '0';
      else return {};
    }
    const lat = (+digits.slice(0, 2) + (+digits.slice(2, 4) + +digits.slice(4, 6) / 100) / 60) * (dest[3] >= 'P' ? 1 : -1);
    let d = info.charCodeAt(1) - 28 + (dest[4] >= 'P' ? 100 : 0);
    if (d >= 180 && d <= 189) d -= 80; else if (d >= 190) d -= 190;
    let min = info.charCodeAt(2) - 28; if (min >= 60) min -= 60;
    const lon = (d + (min + (info.charCodeAt(3) - 28) / 100) / 60) * (dest[5] >= 'P' ? -1 : 1);
    const sp = info.charCodeAt(4) - 28, dc = info.charCodeAt(5) - 28, se = info.charCodeAt(6) - 28;
    const speed = (sp * 10 + Math.floor(dc / 10)) % 800, course = ((dc % 10) * 100 + se) % 400;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return {};
    return { lat, lon, speed, course, comment: info.slice(9) };
  }

  // ---------- ACARS ----------
  const INT = 12500, MFLEN = 11, OVER = 12;
  const MF = Float32Array.from({ length: MFLEN * OVER + 1 }, (_, i) => Math.max(0, Math.cos(TAU * 600 / INT / OVER * (i - MFLEN * OVER / 2))));
  const crcKermit = bytes => { let c = 0; for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0x8408 : c >>> 1; } return c; };
  const odd = b => { let n = 0; for (; b; b >>= 1) n ^= b & 1; return n; };
  class AcarsDemod { // input: AM envelope at 12.5 kS/s
    constructor(on) {
      this.on = on; this.phi = 0; this.clk = 0; this.s = 0; this.df = 0; this.i = 0; this.dc = 0;
      this.re = new Float32Array(MFLEN); this.im = new Float32Array(MFLEN); this.r = 0; this.reset();
    }
    reset() { this.state = 0; this.bits = 1; this.blk = []; this.crc = []; }
    sample(x) {
      this.dc += (x - this.dc) * 0.005;
      const v = x - this.dc, step = 1800 / INT * TAU + this.df;
      this.phi = (this.phi + step) % TAU;
      this.re[this.i] = v * Math.cos(this.phi); this.im[this.i] = -v * Math.sin(this.phi);
      this.i = (this.i + 1) % MFLEN;
      this.clk += step;
      if (this.clk < 1.5 * Math.PI - step / 2) return;
      this.clk -= 1.5 * Math.PI;
      let o = Math.max(0, Math.min(OVER, Math.floor(OVER * (this.clk / step + 0.5)))), a = 0, b = 0;
      for (let j = 0; j < MFLEN; j++, o += OVER) { const k = (j + this.i) % MFLEN, h = MF[o] || 0; a += h * this.re[k]; b += h * this.im[k]; }
      const l = Math.hypot(a, b) + 1e-8; a /= l; b /= l;
      let vo, err;
      if (this.s & 1) { vo = b; err = vo >= 0 ? -a : a; } else { vo = a; err = vo >= 0 ? b : -b; }
      this.bit(this.s & 2 ? -vo : vo);
      this.s = (this.s + 1) & 3;
      this.df = 0.52 * this.df + 0.48 * 38e-4 * err;
    }
    bit(v) {
      this.r = (this.r >> 1) | (v > 0 ? 0x80 : 0);
      if (--this.bits > 0) return;
      const r = this.r; this.bits = 8;
      switch (this.state) {
        case 0: case 1: // SYN SYN, possibly inverted
          if (r === 0x16) this.state++;
          else if (r === 0xe9) { this.s ^= 2; if (this.state === 0) this.state = 1; }
          else { this.reset(); }
          break;
        case 2: if (r === 0x01) this.state = 3; else this.reset(); break;
        case 3:
          this.blk.push(r);
          if ((r === 0x83 || r === 0x97) && this.blk.length >= 13) this.state = 4;
          else if (this.blk.length > 240) this.reset();
          break;
        default:
          this.crc.push(r);
          if (this.crc.length === 2) { this.finish(); this.reset(); }
      }
    }
    finish() {
      const all = [...this.blk, ...this.crc], ok = () => crcKermit(all) === 0;
      let good = ok(), fixed = 0;
      if (!good) { // repair up to two single-bit errors located by parity
        const bad = this.blk.map((b, i) => odd(b) ? -1 : i).filter(i => i >= 0);
        const tryAt = k => {
          if (k === bad.length) return ok();
          for (let bit = 0; bit < 8; bit++) { all[bad[k]] ^= 1 << bit; if (tryAt(k + 1)) return true; all[bad[k]] ^= 1 << bit; }
          return false;
        };
        if (bad.length && bad.length <= 2) { good = tryAt(0); fixed = bad.length; }
      }
      if (!good) return;
      const t = all.slice(0, this.blk.length - 1).map(b => String.fromCharCode(b & 0x7f)).join('');
      if (t.length < 12) return;
      const m = { mode: t[0], reg: t.slice(1, 8).replace(/^\.+/, ''), ack: t[8] === '\x15' ? '' : t[8], label: t.slice(9, 11).replace('\x7f', 'd'), block: t[11], fixed };
      let text = t.slice(13);
      if (/\d/.test(m.block)) { m.msgNo = text.slice(0, 4); m.flight = text.slice(4, 10).trim(); text = text.slice(10); }
      m.text = text.replace(/\r/g, '').trim();
      this.on(m);
    }
  }

  // ---------- RS41 radiosonde ----------
  const HEADER = [...'0000100001101101010100111000100001000100011010010100100000011111'].map(c => c === '1' ? 1 : -1);
  const MASK = '96833e51b14908983205590ef944c6262160c2ea795d6da15469470cdce85cf1f776827f0799a22c937c3063f5102e61d0bcb4b606aaf423786e3baebf7b4cc1'.match(/../g).map(h => parseInt(h, 16));
  const crc16 = (f, at, n) => { let r = 0xffff; for (let i = at; i < at + n; i++) { r ^= f[i] << 8; for (let j = 0; j < 8; j++) r = (r & 0x8000 ? (r << 1) ^ 0x1021 : r << 1) & 0xffff; } return r; };
  class Rs41Demod { // input: FM-demodulated samples at 48 kS/s
    constructor(on) {
      this.on = on; this.raw = new Float32Array(10); this.sum = 0; this.ring = new Float32Array(1024); this.n = 0;
      this.best = 0; this.frame = null;
    }
    sample(v) {
      const n = this.n++;
      this.sum += v - this.raw[n % 10]; this.raw[n % 10] = v;
      const x = this.sum / 10; this.ring[n & 1023] = x;
      const fr = this.frame;
      if (fr) {
        if (n === fr.next) {
          fr.next += 10;
          fr.thr += (x - (x > fr.thr ? fr.thr + fr.amp : fr.thr - fr.amp)) * 0.01;
          if ((x - fr.thr) * fr.sign > 0) fr.bytes[fr.bit >> 3] |= 1 << (fr.bit & 7);
          if (++fr.bit === 320 * 8) { this.decode(fr.bytes); this.frame = null; }
        }
        return;
      }
      if (n < 640) return;
      let mean = 0; for (let k = 0; k < 64; k++) mean += this.ring[(n - (63 - k) * 10) & 1023];
      mean /= 64;
      let c = 0, e = 0;
      for (let k = 0; k < 64; k++) { const d = this.ring[(n - (63 - k) * 10) & 1023] - mean; c += d * HEADER[k]; e += d * d; }
      const q = c / Math.sqrt(64 * e + 1e-12);
      if (Math.abs(q) > 0.7 && Math.abs(q) > Math.abs(this.best)) {
        this.best = q; this.at = n;
        let hi = 0, lo = 0, h = 0, l = 0;
        for (let k = 0; k < 64; k++) { const s = this.ring[(n - (63 - k) * 10) & 1023]; if (HEADER[k] * q > 0) { hi += s; h++; } else { lo += s; l++; } }
        this.thr = (hi / h + lo / l) / 2; this.amp = (hi / h - lo / l) / 2;
      } else if (this.best && n - this.at >= 5) {
        const bytes = new Uint8Array(320);
        HEADER.forEach((b, k) => { if (b > 0) bytes[k >> 3] |= 1 << (k & 7); });
        this.frame = { bytes, bit: 64, next: this.at + 10, thr: this.thr, amp: this.amp, sign: Math.sign(this.best) };
        this.best = 0;
        while (this.frame.next <= n) this.frame.next += 10;
      }
    }
    decode(x) {
      const f = x.map((b, i) => b ^ MASK[i % 64]);
      const block = (pos, type) => f[pos] === type && pos + f[pos + 1] + 4 <= 320 &&
        crc16(f, pos + 2, f[pos + 1]) === (f[pos + 2 + f[pos + 1]] | f[pos + 3 + f[pos + 1]] << 8);
      if (!block(0x39, 0x79)) return;
      const dv = new DataView(f.buffer);
      const m = { frame: dv.getUint16(0x3b, true), id: String.fromCharCode(...f.subarray(0x3d, 0x45)).trim() };
      if (block(0x112, 0x7b)) {
        const p = [0, 1, 2].map(k => dv.getInt32(0x114 + 4 * k, true) / 100);
        const v = [0, 1, 2].map(k => dv.getInt16(0x120 + 2 * k, true) / 100);
        const a = 6378137, b = 6356752.31424518, lam = Math.atan2(p[1], p[0]), r = Math.hypot(p[0], p[1]), t = Math.atan2(p[2] * a, r * b);
        const phi = Math.atan2(p[2] + (a * a - b * b) / b * Math.sin(t) ** 3, r - (a * a - b * b) / a * Math.cos(t) ** 3);
        const e2 = (a * a - b * b) / (a * a), alt = r / Math.cos(phi) - a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
        if (alt > -1000 && alt < 80000) {
          const sp = Math.sin(phi), cp = Math.cos(phi), sl = Math.sin(lam), cl = Math.cos(lam);
          const vn = -v[0] * sp * cl - v[1] * sp * sl + v[2] * cp, ve = -v[0] * sl + v[1] * cl;
          Object.assign(m, { lat: phi * 180 / Math.PI, lon: lam * 180 / Math.PI, alt, speed: Math.hypot(vn, ve), course: (Math.atan2(ve, vn) * 180 / Math.PI + 360) % 360, climb: v[0] * cp * cl + v[1] * cp * sl + v[2] * sp, sats: f[0x126] });
        }
      }
      this.on(m);
    }
  }

  // ---------- ADS-B ----------
  const modesCrc = (m, n) => {
    let c = 0;
    for (let i = 0; i < n - 3; i++) { c ^= m[i] << 16; for (let j = 0; j < 8; j++) c = c & 0x800000 ? ((c << 1) ^ 0xfff409) & 0xffffff : (c << 1) & 0xffffff; }
    return c ^ (m[n - 3] << 16 | m[n - 2] << 8 | m[n - 1]);
  };
  // A 0.5 us pulse rarely lines up with a 0.5 us sample, so each preamble is matched at several
  // sub-sample offsets and the bits are then read with that offset allowed for.
  const PHASES = [0, 0.2, 0.4, 0.6, 0.8].map(f => {
    const chips = [1, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0];
    const t = chips.map((c, k) => (1 - f) * c + f * (k ? chips[k - 1] : 0));
    const mean = t.reduce((a, v) => a + v) / 16, d = t.map(v => v - mean);
    return { f, d, norm: d.reduce((a, v) => a + v * v, 0) };
  });
  class AdsbDemod { // input: raw IQ at 2 MS/s
    constructor(on) {
      this.on = on; this.seen = new Map(); this.count = 0; this.tail = new Float32Array(0);
      this.strong = 0; this.clipped = 0;
      this.lut = new Float32Array(65536);
      for (let i = 0; i < 256; i++) for (let q = 0; q < 256; q++) this.lut[i << 8 | q] = Math.hypot(i - 127.4, q - 127.4);
    }
    push(iq) {
      const n = iq.length >> 1, old = this.tail.length, m = new Float32Array(old + n);
      m.set(this.tail);
      for (let i = 0; i < n; i++) m[old + i] = this.lut[iq[2 * i] << 8 | iq[2 * i + 1]];
      for (let i = 0; i < 2 * n; i += 2) if (iq[i] === 0 || iq[i] === 255) this.clipped++;
      let j = 0;
      for (; j + 243 < m.length; j++) {
        const on = m[j] + m[j + 1] + m[j + 2] + m[j + 3] + m[j + 7] + m[j + 8] + m[j + 9] + m[j + 10];
        const off = m[j + 4] + m[j + 5] + m[j + 6] + m[j + 11] + m[j + 12] + m[j + 13] + m[j + 14] + m[j + 15];
        if (on < off * 1.3 || m[j] + m[j + 1] < off / 4) continue;
        let mean = 0; for (let k = 0; k < 16; k++) mean += m[j + k];
        mean /= 16;
        let e = 0; for (let k = 0; k < 16; k++) e += (m[j + k] - mean) ** 2;
        const tries = [];
        for (const ph of PHASES) {
          let c = 0; for (let k = 0; k < 16; k++) c += m[j + k] * ph.d[k];
          if (c > 0 && c * c > 0.45 * e * ph.norm) tries.push({ ph, q: c / Math.sqrt(ph.norm), amp: c / ph.norm, mean });
        }
        if (!tries.length) continue;
        tries.sort((x, y) => y.q - x.q);
        const read = (t, mayRepair) => {
          const floor = t.mean - t.amp / 4; // four of the sixteen half-microseconds carry a pulse
          if (!this.slice(m, j, t.ph.f, t.amp, floor, mayRepair)) return false;
          this.strong = Math.max(this.strong, t.amp + floor); j += 14 + this.bits * 2;
          return true;
        };
        if (!tries.some(t => read(t, false))) read(tries[0], true);
      }
      this.tail = m.slice(j);
      this.count += n;
    }
    // Each sample holds part of its own chip and part of the one before, so the bits are chained:
    // a two-state Viterbi search finds the most likely sequence.
    slice(m, j, f, amp, floor, mayRepair) {
      const back = this.back || (this.back = new Uint8Array(224)), msg = new Uint8Array(14);
      // expected samples for [previous bit][this bit]
      const exp = [0, 1].map(prev => [0, 1].map(bit => [amp * ((1 - f) * bit + f * (1 - prev)), amp * ((1 - f) * (1 - bit) + f * bit)]));
      let c0 = 1e12, c1 = 0, len = 14; // the preamble ends quiet, as after a 1
      const trace = last => { msg.fill(0); for (let i = last, st = c1 < c0 ? 1 : 0; i >= 0; i--) { if (st) msg[i >> 3] |= 0x80 >> (i & 7); st = back[2 * i + st]; } };
      for (let i = 0; i < len * 8; i++) {
        const p = j + 16 + 2 * i, x = m[p] - floor, y = m[p + 1] - floor;
        const cost = (prev, bit) => (x - exp[prev][bit][0]) ** 2 + (y - exp[prev][bit][1]) ** 2;
        const a0 = c0 + cost(0, 0), b0 = c1 + cost(1, 0), a1 = c0 + cost(0, 1), b1 = c1 + cost(1, 1);
        back[2 * i] = b0 < a0 ? 1 : 0; back[2 * i + 1] = b1 < a1 ? 1 : 0;
        c0 = Math.min(a0, b0); c1 = Math.min(a1, b1);
        if (i === 11) { // give up early on anything that is not a known message type
          trace(i);
          const df = msg[0] >> 3;
          if (df !== 0 && df !== 4 && df !== 5 && df !== 11 && df !== 16 && df !== 17 && df !== 18 && df !== 20 && df !== 21) return false;
          len = df >= 16 ? 14 : 7;
        }
      }
      trace(len * 8 - 1);
      const df = msg[0] >> 3;
      this.bits = len * 8;
      const crc = modesCrc(msg, len);
      let icao;
      if (df === 17 || df === 18) {
        // a repaired message is only believed for an aircraft already heard cleanly
        if (crc && !(mayRepair && this.repair(msg) && this.seen.has(msg[1] << 16 | msg[2] << 8 | msg[3]))) return false;
        icao = msg[1] << 16 | msg[2] << 8 | msg[3];
        this.seen.set(icao, this.count);
      } else if (df === 11) {
        icao = msg[1] << 16 | msg[2] << 8 | msg[3];
        if (crc > 79 || (crc && !this.seen.has(icao))) return false;
        this.seen.set(icao, this.count);
      } else {
        if (!this.seen.has(crc) || this.count - this.seen.get(crc) > 120e6) return false;
        icao = crc;
      }
      this.on(msg.slice(0, len), icao);
      return true;
    }
    repair(msg) {
      if (!this.syn) {
        this.syn = new Map();
        for (let b = 5; b < 112; b++) { const t = new Uint8Array(14); t[b >> 3] = 0x80 >> (b & 7); this.syn.set(modesCrc(t, 14), b); }
      }
      const b = this.syn.get(modesCrc(msg, 14));
      if (b === undefined) return false;
      msg[b >> 3] ^= 0x80 >> (b & 7);
      return true;
    }
  }
  const cprMod = (a, b) => ((a % b) + b) % b;
  const cprNL = lat => Math.abs(lat) >= 87 ? 1 : Math.floor(TAU / Math.acos(1 - (1 - Math.cos(Math.PI / 30)) / Math.cos(Math.PI * lat / 180) ** 2));
  // even/odd are [lat, lon] 17-bit CPR values; newest says which arrived last
  function cprGlobal(even, odd_, newest) {
    const e = even.map(v => v / 131072), o = odd_.map(v => v / 131072);
    const j = Math.floor(59 * e[0] - 60 * o[0] + 0.5);
    let le = 6 * (cprMod(j, 60) + e[0]), lo = 360 / 59 * (cprMod(j, 59) + o[0]);
    if (le >= 270) le -= 360;
    if (lo >= 270) lo -= 360;
    if (cprNL(le) !== cprNL(lo)) return null;
    const lat = newest ? lo : le, nl = cprNL(lat), ni = Math.max(nl - newest, 1);
    const m = Math.floor(e[1] * (nl - 1) - o[1] * nl + 0.5);
    let lon = 360 / ni * (cprMod(m, ni) + (newest ? o[1] : e[1]));
    if (lon >= 180) lon -= 360;
    return Math.abs(lat) <= 90 ? { lat, lon } : null;
  }
  // a single message is enough when the aircraft is known to be within about 300 km of ref
  function cprLocal(cpr, odd_, ref) {
    const yz = cpr[0] / 131072, xz = cpr[1] / 131072, dlat = 360 / (60 - odd_);
    const lat = dlat * (Math.floor(ref.lat / dlat) + Math.floor(0.5 + cprMod(ref.lat, dlat) / dlat - yz) + yz);
    const dlon = 360 / Math.max(cprNL(lat) - odd_, 1);
    const lon = dlon * (Math.floor(ref.lon / dlon) + Math.floor(0.5 + cprMod(ref.lon, dlon) / dlon - xz) + xz);
    return { lat, lon };
  }
  const altFt = a12 => (a12 & 0x10) ? (((a12 & 0xfe0) >> 1) | (a12 & 0x0f)) * 25 - 1000 : null;
  const CALL = '?ABCDEFGHIJKLMNOPQRSTUVWXYZ????? ???????????????0123456789??????';
  // Keeps one record per aircraft from raw Mode S messages.
  class Aircraft {
    constructor(home) { this.list = new Map(); this.home = home; }
    add(msg, icao, now) {
      let a = this.list.get(icao);
      if (!a) this.list.set(icao, a = { icao: icao.toString(16).toUpperCase().padStart(6, '0'), msgs: 0 });
      a.msgs++; a.seen = now;
      const df = msg[0] >> 3;
      if (df === 4 || df === 20) {
        const c = (msg[2] & 0x1f) << 8 | msg[3];
        if (!(c & 0x40) && (c & 0x10)) { const v = (((c & 0x1f80) >> 2) | ((c & 0x20) >> 1) | (c & 0x0f)) * 25 - 1000; a.alt = v; }
      }
      if (df === 5 || df === 21) a.squawk = squawk((msg[2] & 0x1f) << 8 | msg[3]);
      if (df !== 17 && df !== 18) return a;
      const me = msg.subarray(4, 11), tc = me[0] >> 3;
      const bits = (at, n) => { let v = 0; for (let i = at; i < at + n; i++) v = v * 2 + ((me[i >> 3] >> (7 - (i & 7))) & 1); return v; };
      if (tc >= 1 && tc <= 4) {
        let s = ''; for (let i = 0; i < 8; i++) s += CALL[bits(8 + 6 * i, 6)];
        a.flight = s.trim();
        a.category = 'DCBA'[tc - 1] + (me[0] & 7);
      } else if ((tc >= 9 && tc <= 18) || (tc >= 20 && tc <= 22)) {
        const alt = tc <= 18 ? altFt(bits(8, 12)) : null;
        if (alt !== null) a.alt = alt;
        const f = bits(21, 1), cpr = [bits(22, 17), bits(39, 17)];
        (a.cpr ||= [])[f] = { v: cpr, t: now };
        const [e, o] = a.cpr, near = (p, q) => Math.hypot(p.lat - q.lat, p.lon - q.lon) < 0.4;
        const recent = a.lat !== undefined && now - a.posAt < 60000;
        let p = e && o && Math.abs(e.t - o.t) < 10000 ? cprGlobal(e.v, o.v, f) : null;
        // a matched pair is trusted over a single-message estimate; otherwise ignore jumps
        if (p && recent && !a.approx && !near(p, a) && (a.doubt = (a.doubt || 0) + 1) < 3) p = null;
        else if (p) a.doubt = 0;
        if (p) a.approx = false;
        else if (recent) { const q = cprLocal(cpr, f, a); if (near(q, a)) p = q; }
        else if (this.home) { p = cprLocal(cpr, f, this.home); a.approx = true; }
        if (p) { a.lat = p.lat; a.lon = p.lon; a.posAt = now; }
      } else if (tc === 19 && (bits(5, 3) === 1 || bits(5, 3) === 2)) {
        const ew = bits(14, 10), ns = bits(25, 10);
        if (ew && ns) {
          const k = bits(5, 3) === 2 ? 4 : 1, vx = (ew - 1) * k * (bits(13, 1) ? -1 : 1), vy = (ns - 1) * k * (bits(24, 1) ? -1 : 1);
          a.speed = Math.hypot(vx, vy); a.course = (Math.atan2(vx, vy) * 180 / Math.PI + 360) % 360;
        }
        const vr = bits(37, 9);
        if (vr) a.climb = (vr - 1) * 64 * (bits(36, 1) ? -1 : 1);
      }
      return a;
    }
  }
  function squawk(c) {
    const b = m => c & m ? 1 : 0;
    const A = b(0x0080) * 4 + b(0x0200) * 2 + b(0x0800), B = b(0x0002) * 4 + b(0x0008) * 2 + b(0x0020);
    const C = b(0x0100) * 4 + b(0x0400) * 2 + b(0x1000), D = b(0x0001) * 4 + b(0x0004) * 2 + b(0x0010);
    return `${A}${B}${C}${D}`;
  }

  // ---------- what each decoder needs from the dongle ----------
  const HOME = { lat: -27.1286, lon: 153.052 }; // Beachmere
  const TYPES = {
    adsb: { rate: 2000000, centre: () => 1090e6 },
    ais: { rate: 960000, centre: () => 162.1e6, freqs: () => [161.975e6, 162.025e6], shifts: [-6000, 0, 6000], cut: 7000, fm: true, Demod: AisDemod, parse: parseAis },
    aprs: { rate: 960000, centre: f => f + 0.2e6, freqs: f => [f], def: 145.175e6, shifts: [-6000, 0, 6000], cut: 8000, fm: true, Demod: AprsDemod, parse: parseAx25 },
    acars: { rate: 1200000, centre: () => 131.5e6 - 12500, freqs: () => [131.45e6, 131.55e6, 131.125e6, 130.025e6].filter(f => Math.abs(f - 131.5e6) < 5e5), cut: 4500, out: 12500, Demod: AcarsDemod },
    sonde: { rate: 960000, centre: f => f + 0.2e6, freqs: f => [f], def: 401.5e6, shifts: [-16000, -8000, 0, 8000, 16000], cut: 8000, fm: true, Demod: Rs41Demod },
  };
  class Decoder {
    constructor(type, freq, on) {
      const t = this.t = TYPES[type];
      this.type = type; this.freq = freq || t.def; this.rate = t.rate; this.centre = t.centre(this.freq);
      this.msgs = 0; this.level = -99;
      if (type === 'adsb') {
        const air = new Aircraft(HOME), changed = new Map(); this.changed = changed;
        this.adsb = new AdsbDemod((m, icao) => { this.msgs++; changed.set(icao, air.add(m, icao, Date.now())); });
        this.air = air;
        return;
      }
      this.out = []; this.heard = new Map(); this.pairs = 0; this.demods = [];
      this.ch = t.freqs(this.freq).flatMap(f => (t.shifts || [0]).map(shift => {
        const demod = new t.Demod(raw => {
          const m = t.parse ? t.parse(raw) : raw;
          if (!m) return;
          if (t.stream) { this.msgs++; this.out.push(m); return; }
          m.freq = f;
          const key = type === 'sonde' ? m.id + m.frame : JSON.stringify(m), at = this.pairs / t.rate;
          if (at - this.heard.get(key) < 0.6) return;
          this.heard.set(key, at);
          if (this.heard.size > 300) this.heard.delete(this.heard.keys().next().value);
          this.msgs++; this.out.push(m);
        });
        const fm = t.fm && fmDemod();
        this.demods.push(demod);
        return { c: new Channel(t.rate, f + shift - this.centre, t.rate / (t.out || 48000), t.cut), sink: (a, b) => { if (t.iq) demod.sample(a, b); else demod.sample(fm ? fm(a, b) : Math.hypot(a, b)); this.power += a * a + b * b; this.samples++; } };
      }));
      this.power = 0; this.samples = 0;
    }
    // returns the messages (or changed aircraft) produced by this block of IQ
    push(iq) {
      if (this.adsb) {
        const a = this.adsb;
        a.push(iq);
        this.pairs = (this.pairs || 0) + iq.length / 2;
        if (this.pairs >= 2000000) { // once a second: strongest message and how often the input clipped
          this.level = a.strong ? 20 * Math.log10(a.strong / 181) : -99;
          this.clip = a.clipped / this.pairs; a.strong = 0; a.clipped = 0; this.pairs = 0;
        }
        const list = [...this.changed.values()].map(({ cpr, ...a }) => a);
        this.changed.clear();
        return list;
      }
      for (const c of this.ch) c.c.push(iq, c.sink);
      this.pairs += iq.length / 2;
      if (this.samples > 2000) { this.level = 10 * Math.log10(this.power / this.samples + 1e-12); this.power = 0; this.samples = 0; }
      return this.out.splice(0);
    }
  }
  return { Decoder, TYPES, Channel, AisDemod, AprsDemod, AcarsDemod, Rs41Demod, AdsbDemod, Aircraft, parseAis, parseAx25, crcX25, crcKermit, cprGlobal, modesCrc };
})();
if (typeof module !== 'undefined') module.exports = DEC;
