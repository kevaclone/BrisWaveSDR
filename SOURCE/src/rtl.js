/* RTL2832U + R820T/R860 driver for the RTL-SDR Blog V3, over WebUSB.
   Register sequences follow librtlsdr (GPL-2.0-or-later). */
'use strict';
const XTAL = 28800000;
const BLK = { DEMOD: 0, USB: 1, SYS: 2, IIC: 6 };
const R_ADDR = 0x34;
const HF_LIMIT = 24e6;               // below this the V3 uses Q-branch direct sampling
const FIR = [-54,-36,-41,-40,-32,-14,14,53,101,156,215,273,327,372,404,421];
const R_INIT = [0x83,0x32,0x75,0xc0,0x40,0xd6,0x6c,0xf5,0x63,0x75,0x68,0x6c,0x83,0x80,0x00,
                0x0f,0x00,0xc0,0x30,0x48,0xcc,0x60,0x00,0x54,0xae,0x4a,0xc0];
const MUX = [[0,8,2,0xdf],[50,8,2,0xbe],[55,8,2,0x8b],[60,8,2,0x7b],[65,8,2,0x69],[70,8,2,0x58],
  [75,0,2,0x44],[80,0,2,0x44],[90,0,2,0x34],[100,0,2,0x34],[110,0,2,0x24],[120,0,2,0x24],[140,0,2,0x14],
  [180,0,2,0x13],[220,0,2,0x13],[250,0,2,0x11],[280,0,2,0],[310,0,0x41,0],[450,0,0x41,0],[588,0,0x40,0],[650,0,0x40,0]];
const LNA_STEPS = [0,9,13,40,38,13,31,22,26,31,26,14,19,5,35,13];
const MIX_STEPS = [0,5,10,10,19,9,10,25,17,10,8,16,13,6,3,-8];
const LPF_BW = [1700000,1600000,1550000,1450000,1200000,900000,700000,550000,450000,350000];
const sleep = ms => new Promise(r => setTimeout(r, ms));

class RtlSdr {
  constructor(dev) {
    this.dev = dev;
    this.shadow = new Array(32).fill(0);
    this.ifFreq = 3570000;
    this.direct = false;
    this.freq = 100e6;
    this.rate = 1024000;
    this.ppm = 0;
    this.gain = null;                // null = automatic
    this.queue = Promise.resolve();  // serialises control transfers
    this.streaming = false;
  }

  /* ---- USB register access ---- */
  async ctrlOut(value, index, data) {
    const r = await this.dev.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0, value, index }, data);
    if (r.status !== 'ok') throw new Error('USB write failed (' + r.status + ')');
  }
  async ctrlIn(value, index, len) {
    const r = await this.dev.controlTransferIn({ requestType: 'vendor', recipient: 'device', request: 0, value, index }, len);
    if (r.status !== 'ok') throw new Error('USB read failed (' + r.status + ')');
    return new Uint8Array(r.data.buffer);
  }
  writeReg(block, addr, val, len) {
    const d = len === 1 ? [val & 0xff] : [(val >> 8) & 0xff, val & 0xff];
    return this.ctrlOut(addr, (block << 8) | 0x10, new Uint8Array(d));
  }
  async readReg(block, addr) { return (await this.ctrlIn(addr, block << 8, 1))[0]; }
  async demod(page, addr, val, len = 1) {
    const d = len === 1 ? [val & 0xff] : [(val >> 8) & 0xff, val & 0xff];
    await this.ctrlOut((addr << 8) | 0x20, 0x10 | page, new Uint8Array(d));
    await this.ctrlIn((0x01 << 8) | 0x20, 0x0a, 1);
  }
  xtal() { return XTAL * (1 + this.ppm * 1e-6); }   // crystal frequency after PPM correction
  repeater(on) { return this.demod(1, 0x01, on ? 0x18 : 0x10); }

  /* ---- tuner I2C ---- */
  async rWrite(reg, vals) {
    for (let i = 0; i < vals.length; i += 7) {
      const chunk = vals.slice(i, i + 7);
      for (let j = 0; j < chunk.length; j++) this.shadow[reg + i + j] = chunk[j] & 0xff;
      await this.ctrlOut(R_ADDR, (BLK.IIC << 8) | 0x10, new Uint8Array([reg + i, ...chunk]));
    }
  }
  rMask(reg, val, mask) { return this.rWrite(reg, [(this.shadow[reg] & ~mask) | (val & mask)]); }
  async rRead(len) {
    await this.ctrlOut(R_ADDR, (BLK.IIC << 8) | 0x10, new Uint8Array([0]));
    const d = await this.ctrlIn(R_ADDR, BLK.IIC << 8, len);
    return Array.from(d, b => parseInt(b.toString(2).padStart(8, '0').split('').reverse().join(''), 2));
  }

  /* ---- start-up ---- */
  async open() {
    await this.dev.open();
    if (this.dev.configuration === null) await this.dev.selectConfiguration(1);
    await this.dev.claimInterface(0);
    await this.initBaseband();
    await this.repeater(true);
    await this.ctrlOut(R_ADDR, (BLK.IIC << 8) | 0x10, new Uint8Array([0]));
    const id = (await this.ctrlIn(R_ADDR, BLK.IIC << 8, 1))[0];
    if (id !== 0x69) throw new Error('No R820T/R860 tuner found. This app supports the RTL-SDR Blog V3.');
    await this.tunerInit();
    await this.repeater(false);
    await this.tunerDemodSetup();
    await this.setSampleRate(this.rate);
  }
  async initBaseband() {
    await this.writeReg(BLK.USB, 0x2000, 0x09, 1);
    await this.writeReg(BLK.USB, 0x2158, 0x0002, 2);
    await this.writeReg(BLK.USB, 0x2148, 0x1002, 2);
    await this.writeReg(BLK.SYS, 0x300b, 0x22, 1);
    await this.writeReg(BLK.SYS, 0x3000, 0xe8, 1);
    await this.demod(1, 0x01, 0x14); await this.demod(1, 0x01, 0x10);
    await this.demod(1, 0x15, 0x00); await this.demod(1, 0x16, 0x0000, 2);
    for (let i = 0; i < 6; i++) await this.demod(1, 0x16 + i, 0);
    const f = new Array(20);
    for (let i = 0; i < 8; i++) f[i] = FIR[i] & 0xff;
    for (let i = 0; i < 8; i += 2) {
      const a = FIR[8 + i], b = FIR[9 + i], o = 8 + i * 3 / 2;
      f[o] = (a >> 4) & 0xff; f[o + 1] = ((a << 4) | ((b >> 8) & 0x0f)) & 0xff; f[o + 2] = b & 0xff;
    }
    for (let i = 0; i < 20; i++) await this.demod(1, 0x1c + i, f[i]);
    for (const [p, a, v] of [[0,0x19,0x05],[1,0x93,0xf0],[1,0x94,0x0f],[1,0x11,0x00],[1,0x04,0x00],
                             [0,0x61,0x60],[0,0x06,0x80],[1,0xb1,0x1b],[0,0x0d,0x83]]) await this.demod(p, a, v);
  }
  async tunerDemodSetup() {
    await this.demod(1, 0xb1, 0x1a);
    await this.demod(0, 0x08, 0x4d);
    await this.setIfFreq(this.ifFreq);
    await this.demod(1, 0x15, 0x01);
    await this.demod(0, 0x06, 0x80);
  }
  async setIfFreq(f) {
    const v = -Math.trunc(f * 4194304 / this.xtal());
    await this.demod(1, 0x19, (v >> 16) & 0x3f);
    await this.demod(1, 0x1a, (v >> 8) & 0xff);
    await this.demod(1, 0x1b, v & 0xff);
  }

  /* ---- R820T ---- */
  async tunerInit() {
    await this.rWrite(0x05, R_INIT);
    await this.rMask(0x0c, 0x00, 0x0f);
    await this.rMask(0x13, 49, 0x3f);
    await this.rMask(0x1d, 0x00, 0x38);
    let cal = 0;
    for (let i = 0; i < 2; i++) {
      await this.rMask(0x0b, 0x6b, 0x60);
      await this.rMask(0x0f, 0x04, 0x04);
      await this.rMask(0x10, 0x00, 0x03);
      await this.setPll(56000000);
      await this.rMask(0x0b, 0x10, 0x10);
      await sleep(2);
      await this.rMask(0x0b, 0x00, 0x10);
      await this.rMask(0x0f, 0x00, 0x04);
      cal = (await this.rRead(5))[4] & 0x0f;
      if (cal && cal !== 0x0f) break;
    }
    if (cal === 0x0f) cal = 0;
    const seq = [[0x0a,0x10|cal,0x1f],[0x0b,0x6b,0xef],[0x07,0x00,0x80],[0x06,0x10,0x30],[0x1e,0x60,0x60],
      [0x05,0x00,0x80],[0x1f,0x00,0x80],[0x0f,0x00,0x80],[0x19,0x60,0x60],
      [0x1d,0xe5,0xc7],[0x1c,0x24,0xf8],[0x0d,0x53,0xff],[0x0e,0x75,0xff],[0x05,0x00,0x60],[0x06,0x00,0x08],
      [0x11,0x38,0x38],[0x17,0x30,0x30],[0x0a,0x40,0x60],
      [0x1d,0x00,0x38],[0x1c,0x00,0x04],[0x06,0x00,0x40],[0x1a,0x30,0x30],
      [0x1d,0x18,0x38],[0x1c,0x24,0x04],[0x1e,14,0x1f],[0x1a,0x20,0x30]];
    for (const [r, v, m] of seq) await this.rMask(r, v, m);
  }
  async tunerStandby() {
    for (const [r, v] of [[0x06,0xb1],[0x05,0xa0],[0x07,0x3a],[0x08,0x40],[0x09,0xc0],[0x0a,0x36],
                          [0x0c,0x35],[0x0f,0x68],[0x11,0x03],[0x17,0xf4],[0x19,0x0c]]) await this.rWrite(r, [v]);
  }
  async setMux(lo) {
    let m = MUX[0];
    for (const e of MUX) if (lo >= e[0] * 1e6) m = e;
    await this.rMask(0x17, m[1], 0x08);
    await this.rMask(0x1a, m[2], 0xc3);
    await this.rWrite(0x1b, [m[3]]);
    await this.rMask(0x10, 0x00, 0x0b);
    await this.rMask(0x08, 0x00, 0x3f);
    await this.rMask(0x09, 0x00, 0x3f);
  }
  async setPll(freq) {
    await this.rMask(0x10, 0x00, 0x10);
    await this.rMask(0x1a, 0x00, 0x0c);
    await this.rMask(0x12, 0x80, 0xe0);
    const khz = Math.floor((freq + 500) / 1000);
    let mixDiv = 2, divNum = 0;
    while (mixDiv <= 64) {
      if (khz * mixDiv >= 1770000 && khz * mixDiv < 3540000) {
        for (let d = mixDiv; d > 2; d >>= 1) divNum++;
        break;
      }
      mixDiv <<= 1;
    }
    const fine = ((await this.rRead(5))[4] & 0x30) >> 4;
    if (fine > 2) divNum--; else if (fine < 2) divNum++;
    await this.rMask(0x10, divNum << 5, 0xe0);
    const vco = freq * mixDiv;
    const ref = this.xtal();
    const nint = Math.floor(vco / (2 * ref));
    let fra = Math.floor((vco - 2 * ref * nint) / 1000);
    const ni = Math.floor((nint - 13) / 4), si = nint - 4 * ni - 13;
    await this.rWrite(0x14, [ni + (si << 6)]);
    await this.rMask(0x12, fra === 0 ? 0x08 : 0x00, 0x08);
    const refKhz = Math.floor(ref / 1000);
    let n = 2, sdm = 0;
    while (fra > 1) {
      const step = Math.floor(2 * refKhz / n);
      if (fra > step) {
        sdm += Math.floor(32768 / (n / 2));
        fra -= step;
        if (n >= 0x8000) break;
      }
      n <<= 1;
    }
    await this.rWrite(0x16, [sdm >> 8]);
    await this.rWrite(0x15, [sdm & 0xff]);
    let lock = (await this.rRead(3))[2] & 0x40;
    if (!lock) {
      await this.rMask(0x12, 0x60, 0xe0);
      lock = (await this.rRead(3))[2] & 0x40;
    }
    await this.rMask(0x1a, 0x08, 0x08);
    return !!lock;
  }
  async tunerBandwidth(bw) {
    let r0a, r0b;
    if (bw > 7000000) { r0a = 0x10; r0b = 0x0b; this.ifFreq = 4570000; }
    else if (bw > 6000000) { r0a = 0x10; r0b = 0x2a; this.ifFreq = 4570000; }
    else if (bw > LPF_BW[0] + 350000 + 380000) { r0a = 0x10; r0b = 0x6b; this.ifFreq = 3570000; }
    else {
      r0a = 0x00; r0b = 0x80; this.ifFreq = 2300000;
      let real = 0;
      if (bw > LPF_BW[0] + 350000) { bw -= 380000; this.ifFreq += 380000; real += 380000; } else r0b |= 0x20;
      if (bw > LPF_BW[0]) { bw -= 350000; this.ifFreq += 350000; real += 350000; } else r0b |= 0x40;
      let i = 0;
      while (i < LPF_BW.length && !(bw > LPF_BW[i])) i++;
      i = Math.max(0, i - 1);
      r0b |= 15 - i;
      real += LPF_BW[i];
      this.ifFreq -= Math.floor(real / 2);
    }
    await this.rMask(0x0a, r0a, 0x10);
    await this.rMask(0x0b, r0b, 0xef);
  }

  /* ---- public controls (queued so they never interleave) ---- */
  run(fn) { const p = this.queue.then(fn); this.queue = p.catch(() => {}); return p; }
  async setSampleRate(rate) {
    const ratio = (Math.floor(XTAL * 4194304 / rate) & 0x0ffffffc) >>> 0;
    const real = ratio | ((ratio & 0x08000000) << 1);
    this.rate = XTAL * 4194304 / real;
    await this.demod(1, 0x9f, (ratio >>> 16) & 0xffff, 2);
    await this.demod(1, 0xa1, ratio & 0xffff, 2);
    await this.applyPpm();
    await this.demod(1, 0x01, 0x14); await this.demod(1, 0x01, 0x10);
    if (!this.direct) {
      await this.repeater(true);
      await this.tunerBandwidth(this.rate);
      await this.repeater(false);
      await this.setIfFreq(this.ifFreq);
    }
    await this._tune(this.freq);
  }
  async applyPpm() {
    const o = Math.trunc(-this.ppm * 16777216 / 1e6);
    await this.demod(1, 0x3f, o & 0xff);
    await this.demod(1, 0x3e, (o >> 8) & 0x3f);
  }
  async _tune(freq) {
    this.freq = freq;
    const wantDirect = freq < HF_LIMIT;
    if (wantDirect !== this.direct) await this._setDirect(wantDirect);
    if (this.direct) await this.setIfFreq(freq);
    else {
      await this.repeater(true);
      const lo = freq + this.ifFreq;
      await this.setMux(lo);
      this.locked = await this.setPll(lo);
      await this.repeater(false);
    }
  }
  async _setDirect(on) {
    this.direct = on;
    await this.repeater(true);
    if (on) {
      await this.tunerStandby();
      await this.repeater(false);
      await this.demod(1, 0xb1, 0x1a);
      await this.demod(1, 0x15, 0x00);
      await this.demod(0, 0x08, 0x4d);
      await this.demod(0, 0x06, 0x90);          // Q branch
    } else {
      await this.tunerInit();
      await this.tunerBandwidth(this.rate);
      await this.repeater(false);
      await this.tunerDemodSetup();
      await this._setGain(this.gain);
    }
  }
  async _setGain(tenths) {
    this.gain = tenths;
    if (this.direct) return;
    await this.repeater(true);
    if (tenths === null) {
      await this.rMask(0x05, 0x00, 0x10);
      await this.rMask(0x07, 0x10, 0x10);
      await this.rMask(0x0c, 0x0b, 0x9f);
    } else {
      await this.rMask(0x05, 0x10, 0x10);
      await this.rMask(0x07, 0x00, 0x10);
      await this.rRead(4);
      await this.rMask(0x0c, 0x08, 0x9f);
      let total = 0, lna = 0, mix = 0;
      for (let i = 0; i < 15; i++) {
        if (total >= tenths) break;
        total += LNA_STEPS[++lna];
        if (total >= tenths) break;
        total += MIX_STEPS[++mix];
      }
      await this.rMask(0x05, lna, 0x0f);
      await this.rMask(0x07, mix, 0x0f);
    }
    await this.repeater(false);
  }
  tune(f) { return this.run(() => this._tune(f)); }
  setGain(g) { return this.run(() => this._setGain(g)); }
  setRate(r) { return this.run(() => this.setSampleRate(r)); }
  setPpm(p) { return this.run(async () => { this.ppm = p; await this.applyPpm(); }); }
  setAgc(on) { return this.run(() => this.demod(0, 0x19, on ? 0x25 : 0x05)); }
  setBiasTee(on) {
    return this.run(async () => {
      let r = await this.readReg(BLK.SYS, 0x3004);
      await this.writeReg(BLK.SYS, 0x3004, r & ~1, 1);
      r = await this.readReg(BLK.SYS, 0x3003);
      await this.writeReg(BLK.SYS, 0x3003, r | 1, 1);
      r = await this.readReg(BLK.SYS, 0x3001);
      await this.writeReg(BLK.SYS, 0x3001, on ? r | 1 : r & ~1, 1);
    });
  }

  /* ---- streaming: several bulk reads kept in flight ---- */
  async start(onData, onError) {
    await this.run(async () => {
      await this.writeReg(BLK.USB, 0x2148, 0x1002, 2);
      await this.writeReg(BLK.USB, 0x2148, 0x0000, 2);
    });
    this.streaming = true;
    const SIZE = 65536;            // 16 of these ride out a quarter-second stall at 2.048 MS/s
    const pump = async () => {
      try {
        while (this.streaming) {
          const r = await this.dev.transferIn(1, SIZE);
          if (r.status === 'stall') { await this.dev.clearHalt('in', 1); continue; }
          if (this.streaming && r.data.byteLength) onData(r.data.buffer);
        }
      } catch (e) {
        if (this.streaming) { this.streaming = false; onError(e); }
      }
    };
    for (let i = 0; i < 16; i++) pump();
  }
  async close() {
    this.streaming = false;
    try {
      await this.run(async () => {
        await this.setBiasTeeOff();
        await this.repeater(true); await this.tunerStandby(); await this.repeater(false);
        await this.writeReg(BLK.SYS, 0x3000, 0x20, 1);
      });
    } catch (e) { /* unplugged */ }
    try { await this.dev.releaseInterface(0); await this.dev.close(); } catch (e) { /* gone */ }
  }
  async setBiasTeeOff() {
    const r = await this.readReg(BLK.SYS, 0x3001);
    await this.writeReg(BLK.SYS, 0x3001, r & ~1, 1);
  }
}
