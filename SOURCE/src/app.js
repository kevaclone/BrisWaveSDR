'use strict';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const store = {
  get(k, d) { try { const v = localStorage.getItem('briswave.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('briswave.' + k, JSON.stringify(v)); } catch (e) { /* private window */ } }
};

/* ---------- themes: [bg,panel,panel2,text,dim,a1,a2,a3,line], waterfall stops ---------- */
const THEMES = {
  'Reef': [['#06141f','#0c2233','#12314a','#e6f6ff','#8fb4c9','#22d3ee','#a3e635','#f472b6','#1d4563'],['#020b14','#0b3a75','#0fb5c9','#8ee64a','#ffe14d','#ff4d8d']],
  'Sunset Strip': [['#1a0b24','#2a1238','#3d1b4f','#ffeede','#d3a6c4','#ff8a3d','#ffd166','#ff4f81','#5b2b6e'],['#10041a','#3d1266','#a0208a','#ff4f5e','#ff9f1c','#fff3b0']],
  'Neon Valley': [['#08060f','#141022','#201a36','#f3f0ff','#a79fd0','#00f5d4','#fee440','#f15bb5','#342b59'],['#000000','#2b00a8','#8b00ff','#ff00a8','#00f5d4','#ffffff']],
  'Outback': [['#1c0f08','#2d190e','#412616','#fbeedc','#d0ab8a','#ff7a33','#f4c95d','#57c4ad','#65402a'],['#120804','#4a1b0c','#9c3b16','#e8711c','#f4c95d','#fff8e7']],
  'Rainforest': [['#06170f','#0d2619','#153826','#eafff1','#97c4a8','#34d399','#facc15','#fb7185','#22553a'],['#010a05','#064e3b','#059669','#84cc16','#facc15','#fef9c3']],
  'Daylight': [['#f4f7fb','#ffffff','#e7eef8','#14233a','#526581','#0369a1','#15803d','#be185d','#c3d2e8'],['#eef3fa','#bfdbfe','#3b82f6','#7c3aed','#db2777','#7c2d12']]
};
const VARS = ['--bg','--panel','--panel2','--text','--dim','--a1','--a2','--a3','--line'];
let lut = [], colours = {};
function applyTheme(name) {
  const [ui, stops] = THEMES[name] || THEMES.Reef;
  VARS.forEach((v, i) => document.documentElement.style.setProperty(v, ui[i]));
  colours = { bg: ui[0], dim: ui[4], a1: ui[5], a2: ui[6], a3: ui[7], line: ui[8] };
  const rgb = stops.map(h => [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16)));
  lut = Array.from({ length: 256 }, (_, i) => {
    const p = i / 255 * (rgb.length - 1), k = Math.min(rgb.length - 2, Math.floor(p)), f = p - k;
    return rgb[k].map((c, j) => c + (rgb[k + 1][j] - c) * f);
  });
  store.set('theme', name);
}

/* ---------- state ---------- */
const MODES = { WFM: [180000, 80000, 200000, 100000], NFM: [12500, 6000, 25000, 12500], AM: [9000, 4000, 16000, 9000],
                USB: [2700, 1500, 4000, 1000], LSB: [2700, 1500, 4000, 1000], CW: [500, 100, 1200, 100], DAB: [1536000, 1536000, 1536000, 1712000] };
const STEPS = [10, 100, 1000, 5000, 8333.333, 9000, 12500, 25000, 100000, 200000, 1712000];
const S = Object.assign({ vfo: 104.5e6, mode: 'WFM', bw: 180000, step: 100000, rate: 1024000 }, store.get('last', {}));
let centre = S.vfo - S.rate / 4, sdr = null, running = null /* 'usb' | 'demo' */, fsActual = S.rate;
let lastSpec = null, floorDb = -70, level = -120, pendingIq = 0, scanTimer = null, dataSes = null;

/* ---------- DSP worker and audio ---------- */
const workerUrl = URL.createObjectURL(new Blob([$('dsp').textContent], { type: 'text/javascript' }));
const worker = new Worker(workerUrl);
let audioCtx = null, node = null, gainNode = null, rec = null;
const WORKLET = `class P extends AudioWorkletProcessor{
  constructor(){super();this.q=[];this.n=0;this.o=0;this.go=false;
    this.pre=4800;this.max=19200;this.port.onmessage=e=>{if(e.data.pre){this.pre=e.data.pre;this.max=e.data.max;return}if(e.data==='flush'){this.q=[];this.n=0;this.o=0;this.go=false;return}
      this.q.push(e.data);this.n+=e.data[0].length;while(this.n>this.max&&this.q.length>1){this.n-=this.q.shift()[0].length;this.o=0}}}
  process(_,out){const L=out[0][0],R=out[0][1]||out[0][0];if(!this.go){if(this.n<this.pre)return true;this.go=true}
    for(let i=0;i<L.length;i++){const b=this.q[0];if(!b){this.go=false;break}L[i]=b[0][this.o];R[i]=b[1][this.o];this.n--;
      if(++this.o>=b[0].length){this.q.shift();this.o=0}}return true}}
registerProcessor('bw-audio',P);`;
async function startAudio() {
  if (!audioCtx) {
    audioCtx = new AudioContext({ sampleRate: 48000 });
    await audioCtx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })));
    node = new AudioWorkletNode(audioCtx, 'bw-audio', { outputChannelCount: [2] });
    gainNode = audioCtx.createGain();
    node.connect(gainNode).connect(audioCtx.destination);
    setVolume(); bufferFor(S.mode);
  }
  await audioCtx.resume();
}
function bufferFor(mode) { if (node) node.port.postMessage(mode === 'DAB' ? { pre: 14400, max: 48000 } : { pre: 4800, max: 19200 }); }
function setVolume() { const v = +$('vol').value; $('volV').textContent = v + '%'; if (gainNode) gainNode.gain.value = (v / 100) ** 2 * 2; }

worker.onmessage = e => {
  const m = e.data;
  if (m.ack) { pendingIq--; return; }
  if (m.decoded) { onData(m.decoded); return; }
  if (m.prog !== undefined) { onProg(m.prog); return; }
  if (m.slide !== undefined) { showSlide(m.slide); return; }
  if (m.dab) { if (S.mode === 'DAB') onDab(m.dab); return; }
  if (m.spectrum) { lastSpec = m.spectrum; draw(); }
  if (m.level !== undefined) {
    level = m.level;
    $('meterBar').style.width = Math.max(0, Math.min(100, (level + 70) / 70 * 100)) + '%';
    $('meterText').textContent = `${level.toFixed(0)} dBFS${m.open ? '' : ' · squelched'}${m.stereo ? ' · STEREO' : ''}${m.clip > 0.01 ? ' · OVERLOAD, reduce gain' : ''}`;
  }
  if (m.left && running) {
    if (rec) rec.push(m.left.slice(), m.right.slice());
    if (node) node.port.postMessage([m.left, m.right], [m.left.buffer, m.right.buffer]);
  }
};
worker.onerror = e => status('Signal processing stopped: ' + e.message, true);

/* RDS, tones and calls heard on the current channel */
let prog = { calls: [] };
function onProg(p) {
  if (!p) prog = { calls: [] };
  else if (p.rds) prog.rds = p.rds;
  else if (p.tone) prog.tone = p.tone;
  else if (p.call) prog.calls = [`${new Date().toLocaleTimeString('en-AU', { hour12: false })} ${p.call}`, ...prog.calls].slice(0, 4);
  const r = prog.rds, parts = [];
  if (r) parts.push(['RDS', [r.ps, r.pty, r.pi && 'PI ' + r.pi].filter(Boolean).join(' · ')], ['', r.rt]);
  if (prog.tone) parts.push(['Tone', prog.tone]);
  if (prog.calls.length) parts.push(['Calls', prog.calls.join('   ')]);
  const box = $('prog');
  box.replaceChildren(...parts.filter(x => x[1]).map(([k, v]) => { const d = el('div'); if (k) d.append(el('b', '', k + ' ')); d.append(v); return d; }));
}
let slideUrl = null;
function showSlide(s) {
  if (slideUrl) URL.revokeObjectURL(slideUrl);
  slideUrl = s ? URL.createObjectURL(new Blob([s.data], { type: s.mime })) : null;
  const img = $('dabSlide');
  img.hidden = !s;
  if (s) img.src = slideUrl; else img.removeAttribute('src');
}
function status(msg, err) { $('status').textContent = msg; $('status').className = err ? 'err' : ''; }
function sendConfig() {
  worker.postMessage({ cmd: 'config', centre, config: { fs: fsActual, mode: dataSes && !dataSes.waiting ? 'DAB' : S.mode, bw: S.bw, offset: dataSes ? 0 : S.vfo - centre,
    squelch: +$('sq').value, stereo: $('stereo').checked, pitch: 700 } });
}

/* Retune the hardware only when the wanted frequency leaves the visible window. */
let tuneBusy = false, tuneWanted = null;
async function hardwareTune(f) {
  tuneWanted = f;
  if (tuneBusy || !sdr) return;
  tuneBusy = true;
  try { while (tuneWanted !== null && sdr) { const t = tuneWanted; tuneWanted = null; await sdr.tune(t); } }
  catch (e) { status('Tuning failed: ' + e.message, true); }
  tuneBusy = false;
}
function setFreq(f, recentre) {
  S.vfo = Math.round(Math.max(500e3, Math.min(1766e6, f)));
  const off = S.vfo - centre;
  if (recentre || S.mode === 'DAB' || Math.abs(off) > fsActual * 0.5 - S.bw / 2 - 10000 || Math.abs(off) < S.bw / 2 + 3000) {
    centre = S.mode === 'DAB' ? S.vfo : Math.round(S.vfo - fsActual / 4);
    hardwareTune(centre);
    clearFall();
  }
  sendConfig(); showFreq(); store.set('last', S);
  if (!lastSpec) draw();
}
async function setRate(r) {
  S.rate = r; fsActual = r; $('rate').value = r;
  if (sdr) { await sdr.setRate(r); fsActual = sdr.rate; }
}
async function setMode(mode, bw) {
  const changedDab = (mode === 'DAB') !== (S.mode === 'DAB');
  S.mode = mode; S.bw = bw || MODES[mode][0]; S.step = MODES[mode][3];
  bufferFor(mode);
  if (changedDab && node) node.port.postMessage('flush');
  const want = mode === 'DAB' ? 2048000 : +store.get('span', 1024000);
  if (want !== S.rate || changedDab) await setRate(want);
  const b = $('bw'); b.min = MODES[mode][1]; b.max = MODES[mode][2]; b.step = 100; b.value = S.bw; b.disabled = mode === 'DAB';
  $('bwV').textContent = S.bw >= 1000 ? (S.bw / 1000).toFixed(1) + ' kHz' : S.bw + ' Hz';
  $('step').value = STEPS.reduce((a, c) => Math.abs(c - S.step) < Math.abs(a - S.step) ? c : a);
  for (const x of $('modes').children) x.classList.toggle('on', x.textContent === mode);
}

/* ---------- start / stop ---------- */
async function stop() {
  stopScan(); stopDabScan();
  const s = sdr; sdr = null; running = null;
  worker.postMessage({ cmd: 'demo', on: false });
  worker.postMessage({ cmd: 'data', type: null });
  if (dataSes) dataSes = { type: dataSes.type, waiting: true };
  if (node) node.port.postMessage('flush');
  if (s) await s.close();
  pendingIq = 0;
  $('start').textContent = '▶ Start dongle'; $('start').classList.remove('on');
  $('demo').classList.remove('on');
}
let dropped = 0, usbBytes = 0, usbMeter = { at: 0, bytes: 0, msps: 0 };
async function startUsb() {
  if (!navigator.usb) return status('This browser has no WebUSB. Use Microsoft Edge or Google Chrome.', true);
  try {
    await stop();
    await startAudio();
    const filters = [{ vendorId: 0x0bda, productId: 0x2838 }, { vendorId: 0x0bda, productId: 0x2832 }];
    const known = (await navigator.usb.getDevices()).find(d => d.vendorId === 0x0bda);
    const dev = known || await navigator.usb.requestDevice({ filters });
    status('Opening dongle…');
    const s = new RtlSdr(dev);
    s.rate = S.rate; s.ppm = +$('ppm').value; s.freq = centre;
    await s.open();
    sdr = s; running = 'usb'; fsActual = s.rate;
    await s.setGain(gainTenths());
    await s.setAgc($('agc').checked);
    await s.setBiasTee($('bias').checked);
    setFreq(S.vfo, true);
    await s.start(buf => {
      usbBytes += buf.byteLength;
      if (pendingIq > (S.mode === 'DAB' || dataSes ? 32 : 8)) { dropped++; return; }
      pendingIq++;
      worker.postMessage({ cmd: 'iq', buf }, [buf]);
    }, e => { stop(); status('Dongle disconnected: ' + e.message, true); });
    $('start').textContent = '■ Stop'; $('start').classList.add('on');
    status(`Receiving from ${dev.productName || 'RTL-SDR'}`);
    if (dataSes) enterData(dataSes.type);
  } catch (e) {
    await stop();
    if (e.name === 'NotFoundError') status('No dongle chosen. If the list was empty, install the WinUSB driver (see Help).', true);
    else if (/claim|open|Access/i.test(e.message)) status('Could not open the dongle. Close other SDR programs and check the WinUSB driver (see Help).', true);
    else status(e.message, true);
  }
}
async function startDemo() {
  const was = running === 'demo';
  await stop();
  if (was) return status('Demo stopped.');
  await leaveData();
  await startAudio();
  running = 'demo'; $('demo').classList.add('on');
  if (S.mode === 'DAB') await setMode('WFM');
  setFreq(S.vfo, true);
  worker.postMessage({ cmd: 'demo', on: true });
  status('Demo mode: these are made-up test signals, not real radio.');
}

/* ---------- display ---------- */
const spec = $('spec'), fall = $('fall');
const fctx = fall.getContext('2d'), sctx = spec.getContext('2d');
function resize() {
  for (const c of [spec, fall]) { c.width = Math.max(100, c.clientWidth); c.height = Math.max(50, c.clientHeight); }
  clearFall(); draw();
}
function clearFall() { fctx.fillStyle = colours.bg || '#000'; fctx.fillRect(0, 0, fall.width, fall.height); }
function view() {   // visible frequency range
  const span = fsActual / 2 ** +$('zoom').value;
  let lo = (+$('zoom').value ? S.vfo : centre) - span / 2;
  lo = Math.max(centre - fsActual / 2, Math.min(centre + fsActual / 2 - span, lo));
  return { lo, span };
}
const fmt = (hz, d = 4) => (hz / 1e6).toFixed(d);
function draw() {
  const w = spec.width, h = spec.height, { lo, span } = view(), x = f => (f - lo) / span * w;
  sctx.fillStyle = colours.bg; sctx.fillRect(0, 0, w, h);
  let px = null;
  if (lastSpec) {
    const N = lastSpec.length;
    const sorted = Float32Array.from(lastSpec).sort();
    floorDb += 0.1 * (sorted[N >> 2] - floorDb);
    px = new Float32Array(w);
    for (let i = 0; i < w; i++) {
      const a = Math.floor(((lo + i / w * span) - centre + fsActual / 2) / fsActual * N);
      const b = Math.max(a + 1, Math.floor(((lo + (i + 1) / w * span) - centre + fsActual / 2) / fsActual * N));
      let v = -140;
      for (let k = Math.max(0, a); k < Math.min(N, b); k++) v = Math.max(v, lastSpec[k]);
      px[i] = v;
    }
  }
  const bottom = floorDb - 8, range = 65, y = db => h - 18 - (db - bottom) / range * (h - 24);
  // grid and frequency labels
  const raw = span / Math.max(3, w / 130), mag = 10 ** Math.floor(Math.log10(raw));
  const tick = [1, 2, 5, 10].map(m => m * mag).find(v => v >= raw);
  sctx.font = '11px Consolas,monospace'; sctx.textAlign = 'center';
  for (let f = Math.ceil(lo / tick) * tick; f < lo + span; f += tick) {
    sctx.strokeStyle = colours.line; sctx.beginPath(); sctx.moveTo(x(f), 0); sctx.lineTo(x(f), h - 16); sctx.stroke();
    sctx.fillStyle = colours.dim; sctx.fillText(fmt(f, tick < 1000 ? 4 : 3), x(f), h - 4);
  }
  // passband
  const bw = S.bw, a = S.mode === 'USB' ? S.vfo + 150 : S.mode === 'LSB' ? S.vfo - 150 - bw : S.vfo - bw / 2;
  sctx.globalAlpha = 0.18; sctx.fillStyle = colours.a3; sctx.fillRect(x(a), 0, Math.max(2, bw / span * w), h - 16); sctx.globalAlpha = 1;
  if (px) {
    const g = sctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, colours.a3); g.addColorStop(0.5, colours.a2); g.addColorStop(1, colours.a1);
    sctx.beginPath(); sctx.moveTo(0, h - 16);
    for (let i = 0; i < w; i++) sctx.lineTo(i, Math.min(h - 16, y(px[i])));
    sctx.lineTo(w, h - 16); sctx.closePath();
    sctx.fillStyle = g; sctx.globalAlpha = 0.45; sctx.fill(); sctx.globalAlpha = 1;
    sctx.strokeStyle = g; sctx.lineWidth = 1.3; sctx.stroke(); sctx.lineWidth = 1;
    // one new waterfall line
    const fw = fall.width, br = +$('bright').value;
    fctx.drawImage(fall, 0, 0, fw, fall.height - 2, 0, 2, fw, fall.height - 2);
    const img = fctx.createImageData(fw, 2);
    for (let i = 0; i < fw; i++) {
      const v = px[Math.min(w - 1, Math.floor(i * w / fw))];
      const c = lut[Math.max(0, Math.min(255, Math.round((v - floorDb + 3 + br) / 45 * 255)))];
      for (const o of [i * 4, (fw + i) * 4]) { img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255; }
    }
    fctx.putImageData(img, 0, 0);
  }
  sctx.strokeStyle = colours.a3; sctx.beginPath(); sctx.moveTo(x(S.vfo), 0); sctx.lineTo(x(S.vfo), h - 16); sctx.stroke();
}
function showFreq() {
  const d = String(S.vfo).padStart(10, '0'), box = $('freq');
  box.textContent = '';
  let lead = true;
  for (let i = 0; i < 10; i++) {
    if (d[i] !== '0' || i >= 3) lead = false;
    if (lead) continue;
    if (i === 4 || i === 7) box.append(i === 4 ? '.' : ' ');
    const s = el('span', '', d[i]), place = 10 ** (9 - i);
    s.onwheel = e => { e.preventDefault(); userTune(S.vfo + (e.deltaY < 0 ? place : -place)); };
    s.onclick = e => userTune(S.vfo + (e.offsetY < s.offsetHeight / 2 ? place : -place));
    box.append(s);
  }
  box.append(el('small', '', 'MHz ' + S.mode));
}
function userTune(f) { stopScan(); stopDabScan(); if (dataSes) return leaveData().then(() => setFreq(f)); setFreq(f); }
for (const c of [spec, fall]) {
  c.onclick = e => {
    const r = c.getBoundingClientRect(), { lo, span } = view();
    let f = lo + (e.clientX - r.left) / r.width * span;
    const snap = S.mode === 'USB' || S.mode === 'LSB' || S.mode === 'CW' ? 100 : S.mode === 'WFM' ? 100000 : 1000;
    userTune(Math.round(f / snap) * snap);
  };
  c.onwheel = e => { e.preventDefault(); userTune(S.vfo + (e.deltaY < 0 ? 1 : -1) * +$('step').value); };
}

/* ---------- memories ---------- */
const CATS = ['Broadcast', 'HF', 'Air', 'Marine', 'PMR/UHF', 'Amateur', 'Emergency', 'DAB+', 'Mine'];
const CAT_COLOUR = ['#22d3ee', '#a78bfa', '#38bdf8', '#34d399', '#fbbf24', '#f472b6', '#f87171', '#fb923c', '#a3e635'];
const GROUPS = MEMORY_FILES.flatMap(f => f.groups);
let mine = store.get('mine', []), cat = 'Broadcast', shown = [];
const openGroups = new Set(['Brisbane FM']);
async function tuneMemory(m) {
  await leaveData();
  stopDabScan();
  let mode = m.m === 'FM' ? 'NFM' : m.m;
  if (!MODES[mode]) mode = 'NFM';
  const bw = m.bw || (mode === 'AM' && m.f > 108 && m.f < 137 ? 8000 : undefined);
  await setMode(mode, bw);
  setFreq(m.f * 1e6, true);
}
function memRow(m, removable) {
  const b = el('button', 'm');
  b.append(el('span', '', m.n), el('span', 'fq', m.ch ? m.ch + ' ' + m.f.toFixed(3) : m.f.toFixed(m.f < 30 || m.m === 'NFM' ? 4 : 3)), el('span', 'md', m.m));
  if (m.note) b.append(el('span', 'nt', m.note));
  b.onclick = () => { stopScan(); select(b); if (m.m === 'DAB') listenDab(m); else tuneMemory(m); };
  if (removable) { b.title = 'Right-click to delete'; b.oncontextmenu = e => { e.preventDefault(); mine.splice(mine.indexOf(m), 1); store.set('mine', mine); renderList(); }; }
  return b;
}
function select(b) { document.querySelectorAll('.m.sel').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); }
function groupEl(g, i, forceOpen) {
  const d = el('details'), s = el('summary', '', `${g.group} (${g.items.length})`);
  d.style.setProperty('--c', CAT_COLOUR[(CATS.indexOf(g.tab) + i) % CAT_COLOUR.length]);
  d.open = forceOpen || openGroups.has(g.group);
  d.ontoggle = () => d.open ? openGroups.add(g.group) : openGroups.delete(g.group);
  d.append(s, ...g.items.map(m => memRow(m, g.tab === 'Mine')));
  d.group = g;
  return d;
}
function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const all = GROUPS.concat([{ tab: 'Mine', group: 'My memories', items: mine }]);
  shown = q ? all.map(g => Object.assign({}, g, { items: g.items.filter(m => (m.n + ' ' + m.f + ' ' + (m.note || '') + ' ' + g.group).toLowerCase().includes(q)) })).filter(g => g.items.length)
            : all.filter(g => g.tab === cat);
  $('list').replaceChildren(...shown.map((g, i) => groupEl(g, i, !!q || g.tab === 'Mine')));
  if (!shown.length) $('list').append(el('p', '', 'Nothing matches.'));
}
function renderMemories() {
  $('cats').replaceChildren(...CATS.map((c, i) => {
    const b = el('button', c === cat ? 'on' : '', c);
    b.style.borderColor = CAT_COLOUR[i];
    b.onclick = () => { cat = c; $('search').value = ''; renderMemories(); };
    return b;
  }));
  renderList();
}

/* Scanner: step through the open groups, pause while the channel stands above the noise. */
function channelBusy() {
  if (!lastSpec) return false;
  const N = lastSpec.length, at = f => Math.round((f - centre + fsActual / 2) / fsActual * N);
  let peak = -140;
  const half = Math.min(S.bw / 2, 8000);
  for (let k = Math.max(0, at(S.vfo - half)); k <= Math.min(N - 1, at(S.vfo + half)); k++) peak = Math.max(peak, lastSpec[k]);
  const sq = +$('sq').value;
  return sq > -100 ? level > sq : peak > floorDb + 15;
}
function stopScan() { clearTimeout(scanTimer); scanTimer = null; const b = $('scan'); if (b) { b.textContent = 'Scan open group'; b.classList.remove('on'); } }
function toggleScan() {
  if (scanTimer) return stopScan();
  const rows = [];
  for (const d of $('list').querySelectorAll('details[open]')) d.querySelectorAll('.m').forEach((b, i) => { if (d.group.items[i].m !== 'DAB') rows.push([b, d.group.items[i]]); });
  if (!rows.length) return status('Open a memory group first, then scan.', true);
  if (!running) return status('Start the dongle or demo before scanning.', true);
  $('scan').textContent = 'Stop scan'; $('scan').classList.add('on');
  let i = 0;
  const next = async () => {
    const [b, m] = rows[i++ % rows.length];
    select(b); b.scrollIntoView({ block: 'nearest' });
    await tuneMemory(m);
    if (!scanTimer) return;
    const wait = () => { scanTimer = setTimeout(() => channelBusy() ? wait() : next(), 450); };
    wait();
  };
  scanTimer = setTimeout(next, 0);
}

/* ---------- DAB+ ---------- */
const BLOCKS = {};
[[5, 174.928], [6, 181.936], [7, 188.928], [8, 195.936], [9, 202.928], [10, 209.936], [11, 216.928], [12, 223.936]]
  .forEach(([n, f]) => 'ABCD'.split('').forEach((c, i) => BLOCKS[n + c] = +(f + 1.712 * i).toFixed(3)));
[230.784, 232.496, 234.208, 235.776, 237.488, 239.2].forEach((f, i) => BLOCKS['13' + 'ABCDEF'[i]] = f);
let dabBlock = store.get('dabBlock', '9A'), dabFound = store.get('dabFound', {}), dabNow = null;
let dabWantName = null, dabSid = null, dabScanning = false, dabListKey = '';
const squash = s => s.toLowerCase().replace(/abc|sbs|brisbane|gold coast|[^a-z0-9]/g, '');

async function tuneDab(block, sid = null) {
  await leaveData();
  stopScan();
  if (audioCtx) audioCtx.resume();
  dabBlock = block; dabNow = null; dabSid = sid; store.set('dabBlock', block);
  if (node) node.port.postMessage('flush');
  await setMode('DAB');
  setFreq(BLOCKS[block] * 1e6, true);
  if (sdr) await sdr.queue;                       // wait for the tuner before decoding
  worker.postMessage({ cmd: 'dabReset' });
  if (sid !== null) worker.postMessage({ cmd: 'dabSelect', sid });
  renderDab();
}
function pickStation(sid) { if (audioCtx) audioCtx.resume(); dabSid = sid; if (node) node.port.postMessage('flush'); worker.postMessage({ cmd: 'dabSelect', sid }); renderDab(); }
function listenDab(m) {
  stopDabScan();
  document.querySelector('nav [data-t=dab]').click();
  dabWantName = m.n;
  tuneDab(m.ch);
  if (running !== 'usb') status('Press Start dongle to receive DAB+.', true);
}
function diagnostics(d) {
  const now = performance.now();
  if (now - usbMeter.at > 3000) {
    usbMeter.msps = usbMeter.at ? (usbBytes - usbMeter.bytes) / 2 / (now - usbMeter.at) / 1000 : 0;
    usbMeter.at = now; usbMeter.bytes = usbBytes;
  }
  $('dabDiag').textContent = `USB ${usbMeter.msps.toFixed(3)} of 2.048 MS/s · skipped ${dropped} · gaps ${d.slips} · audio made ${d.produced.toFixed(0)} s` +
    ` · decoder errors ${d.aacErrors} · sound ${audioCtx ? audioCtx.state : 'off'} · volume ${$('vol').value}%`;
}
function onDab(d) {
  diagnostics(d);
  if (d.snr !== null) snrLog.push(d.snr);
  dabNow = d;
  $('meterBar').style.width = (d.sync ? Math.max(0, Math.min(100, (d.snr || 0) * 5)) : 0) + '%';
  $('meterText').textContent = d.sync ? `DAB+ quality ${d.snr === null ? '-' : d.snr.toFixed(0) + ' dB'}` : 'no DAB+ signal';
  if (d.services.length) {
    const old = dabFound[dabBlock];
    if (!old || old.services.length <= d.services.length || old.eid !== d.eid) {
      dabFound[dabBlock] = { ensemble: d.ensemble, eid: d.eid, services: d.services };
      store.set('dabFound', dabFound);
    }
    if (dabWantName) {
      const want = squash(dabWantName);
      const hit = d.services.find(s => squash(s.label) === want) || d.services.find(s => want && (squash(s.label).includes(want) || (squash(s.label).length > 3 && want.includes(squash(s.label)))));
      if (hit) { dabWantName = null; pickStation(hit.sid); }
    }
  }
  renderDab();
}
function renderDab() {
  $('dabBlock').value = dabBlock;
  for (const b of $('dabQuick').children) b.classList.toggle('on', b.textContent === dabBlock);
  const d = dabNow, found = dabFound[dabBlock];
  const pct = v => Math.round(v * 100) + '%';
  $('dabState').textContent = S.mode !== 'DAB' ? 'Choose a block to start DAB+.'
    : running !== 'usb' ? 'Press Start dongle to receive DAB+.'
    : !d || !d.sync ? `${dabBlock}: searching for a signal…`
    : `${dabBlock} ${d.ensemble || ''} · quality ${d.snr === null ? '-' : d.snr.toFixed(0) + ' dB'} · signal ${pct(d.ficQuality)}${d.sid !== null && d.audioQuality !== null ? ' · audio ' + pct(d.audioQuality) : ''} · offset ${d.offsetHz} Hz`;
  const cur = found && found.services.find(s => s.sid === dabSid);
  $('dabName').textContent = cur ? cur.label : 'No station selected';
  $('dabText').textContent = (d && d.sid === dabSid && d.text) || '';
  $('dabInfo').textContent = cur ? `${cur.kbps} kbit/s${d && d.format ? ' · ' + d.format : ''}${cur.plus ? '' : ' · not a DAB+ audio service'}` : '';
  const key = JSON.stringify([dabFound, dabBlock, dabSid]);
  if (key === dabListKey) return;                 // do not rebuild under the pointer
  dabListKey = key;
  const blocks = Object.keys(dabFound).sort((a, b) => BLOCKS[a] - BLOCKS[b]);
  $('dabServices').replaceChildren(...blocks.flatMap((blk, i) => {
    const h = el('h3', '', `${blk} · ${dabFound[blk].ensemble || 'ensemble'} (${dabFound[blk].services.length})`);
    h.style.color = CAT_COLOUR[i % CAT_COLOUR.length];
    return [h, ...dabFound[blk].services.map(s => {
      const b = el('button', 'm' + (blk === dabBlock && s.sid === dabSid ? ' sel' : ''));
      b.disabled = !s.plus;
      b.append(el('span', '', s.label), el('span', 'fq', s.kbps ? s.kbps + 'k' : ''), el('span', 'md', s.plus ? 'DAB+' : ''));
      b.onclick = () => { stopDabScan(); if (blk === dabBlock && S.mode === 'DAB') pickStation(s.sid); else tuneDab(blk, s.sid); };
      return b;
    })];
  }));
}
function stopDabScan() { dabScanning = false; const b = $('dabScan'); if (b) { b.textContent = 'Scan all blocks'; b.classList.remove('on'); } }
async function scanDab() {
  if (dabScanning) return stopDabScan();
  if (running !== 'usb') return status('Start the dongle before scanning.', true);
  dabScanning = true; dabWantName = null; $('dabScan').textContent = 'Stop scan'; $('dabScan').classList.add('on');
  const previous = dabFound;
  dabFound = {};
  const wait = ms => new Promise(r => setTimeout(r, ms));
  for (const blk of Object.keys(BLOCKS)) {
    if (!dabScanning) break;
    await tuneDab(blk);
    await wait(1600);
    if (dabScanning && dabNow && dabNow.sync) await wait(4000);   // let the names arrive
  }
  if (!Object.keys(dabFound).length) dabFound = previous;
  store.set('dabFound', dabFound);
  const n = Object.values(dabFound).reduce((a, x) => a + x.services.length, 0);
  stopDabScan(); renderDab();
  status(`DAB+ scan finished: ${n} services on ${Object.keys(dabFound).length} blocks.`);
}
/* Try each tuner gain on the current block and keep the one with the cleanest signal. */
let snrLog = [], gainSearch = false;
function setTunerGain(v) { $('gain').value = v; $('dabGain').value = v; showSliders(); return sdr ? sdr.setGain(gainTenths()) : null; }
async function findGain() {
  if (running !== 'usb' || S.mode !== 'DAB') return status('Start the dongle and choose a DAB+ block first.', true);
  if (gainSearch) return;
  stopDabScan(); gainSearch = true;
  const block = dabBlock, original = +$('gain').value, wait = ms => new Promise(r => setTimeout(r, ms));
  let best = { v: original, snr: -Infinity };
  for (const v of [-1, 9, 17, 23, 30, 36, 42, 49]) {
    if (dabBlock !== block || S.mode !== 'DAB' || running !== 'usb') break;
    status(`Trying gain ${v < 0 ? 'auto' : v + ' dB'}…`);
    await setTunerGain(v);
    await wait(1500); snrLog = []; await wait(1600);
    const snr = snrLog.length ? snrLog.reduce((a, b) => a + b, 0) / snrLog.length : -Infinity;
    if (snr > best.snr) best = { v, snr };
  }
  await setTunerGain(best.v);
  gainSearch = false;
  status(best.snr > -Infinity ? `Best gain on ${block}: ${best.v < 0 ? 'auto' : best.v + ' dB'} (quality ${best.snr.toFixed(1)} dB).` : 'No DAB+ signal at any gain; gain left as it was.', best.snr === -Infinity);
}
function initDab() {
  $('dabGain').oninput = e => setTunerGain(e.target.value);
  $('dabBest').onclick = findGain;
  for (const [name, f] of Object.entries(BLOCKS)) { const o = el('option', '', `${name}  ${f.toFixed(3)} MHz`); o.value = name; $('dabBlock').append(o); }
  for (const name of ['8B', '9A', '9B', '9C', '9D']) {
    const b = el('button', '', name);
    b.onclick = () => { stopDabScan(); dabWantName = null; tuneDab(name); };
    $('dabQuick').append(b);
  }
  $('dabBlock').onchange = e => { stopDabScan(); dabWantName = null; tuneDab(e.target.value); };
  $('dabScan').onclick = scanDab;
  renderDab();
}

/* ---------- recording ---------- */
function wav(chunks) {
  const n = chunks.reduce((a, c) => a + c[0].length, 0), v = new DataView(new ArrayBuffer(44 + n * 4));
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, 48000, true); v.setUint32(28, 192000, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 4, true);
  let o = 44;
  for (const [l, r] of chunks) for (let i = 0; i < l.length; i++, o += 4) { v.setInt16(o, l[i] * 32767, true); v.setInt16(o + 2, r[i] * 32767, true); }
  return new Blob([v], { type: 'audio/wav' });
}
function download(blob, name) { const a = el('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
function toggleRec() {
  if (!rec) {
    const chunks = []; let n = 0;
    rec = { chunks, push(l, r) { chunks.push([l, r]); if ((n += l.length) > 48000 * 1800) toggleRec(); } };
    $('rec').textContent = '■ Stop and save'; $('rec').classList.add('on');
  } else {
    if (rec.chunks.length) download(wav(rec.chunks), `briswave_${fmt(S.vfo)}MHz_${Date.now()}.wav`);
    rec = null; $('rec').textContent = '● Record audio'; $('rec').classList.remove('on');
  }
}

/* ---------- wiring ---------- */
const gainTenths = () => +$('gain').value < 0 ? null : +$('gain').value * 10;
function showSliders() {
  $('gainV').textContent = $('dabGainV').textContent = +$('gain').value < 0 ? 'auto' : $('gain').value + ' dB';
  $('dabGain').value = $('gain').value;
  $('sqV').textContent = +$('sq').value <= -100 ? 'off' : $('sq').value + ' dB';
  $('zoomV').textContent = 2 ** +$('zoom').value + '×';
  $('brV').textContent = $('bright').value;
}
function init() {
  for (const n of Object.keys(THEMES)) $('theme').append(el('option', '', n));
  $('theme').value = store.get('theme', 'Reef');
  applyTheme($('theme').value);
  $('theme').onchange = e => { applyTheme(e.target.value); clearFall(); draw(); };
  for (const m of ['WFM', 'NFM', 'AM', 'USB', 'LSB', 'CW']) {
    const b = el('button', '', m);
    b.onclick = async () => { await leaveData(); stopScan(); stopDabScan(); await setMode(m); setFreq(S.vfo, true); };
    $('modes').append(b);
  }
  for (const s of STEPS) { const o = el('option', '', s >= 1000 ? +(s / 1000).toFixed(2) + ' kHz' : s + ' Hz'); o.value = s; $('step').append(o); }
  document.querySelectorAll('[data-step]').forEach(b => b.onclick = () => userTune(S.vfo + b.dataset.step * +$('step').value));
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
    document.querySelectorAll('nav button, section').forEach(x => x.classList.remove('on'));
    b.classList.add('on'); $(b.dataset.t).classList.add('on');
  });
  $('start').onclick = () => running === 'usb' ? stop().then(() => status('Stopped.')) : startUsb();
  $('demo').onclick = startDemo;
  $('vol').oninput = setVolume;
  $('bw').oninput = e => { S.bw = +e.target.value; $('bwV').textContent = S.bw >= 1000 ? (S.bw / 1000).toFixed(1) + ' kHz' : S.bw + ' Hz'; sendConfig(); draw(); };
  $('sq').oninput = () => { showSliders(); sendConfig(); };
  $('stereo').onchange = sendConfig;
  $('gain').oninput = () => { showSliders(); if (sdr) sdr.setGain(gainTenths()); };
  $('agc').onchange = e => sdr && sdr.setAgc(e.target.checked);
  $('bias').onchange = e => sdr && sdr.setBiasTee(e.target.checked);
  $('ppm').onchange = e => { if (sdr) sdr.setPpm(+e.target.value || 0).then(() => hardwareTune(centre)); store.set('ppm', +e.target.value || 0); };
  $('ppm').value = store.get('ppm', 0);
  $('rate').onchange = async e => { store.set('span', +e.target.value); if (S.mode !== 'DAB') { await setRate(+e.target.value); setFreq(S.vfo, true); } else e.target.value = S.rate; };
  $('zoom').oninput = () => { showSliders(); clearFall(); draw(); };
  $('bright').oninput = showSliders;
  $('direct').onkeydown = e => {
    if (e.key !== 'Enter') return;
    const t = e.target.value.trim().toLowerCase(), v = parseFloat(t);
    if (v > 0) { userTune(v * (t.endsWith('k') ? 1e3 : 1e6)); e.target.value = ''; }
  };
  $('rec').onclick = toggleRec;
  $('save').onclick = () => {
    const n = prompt('Name for this memory', `${fmt(S.vfo)} ${S.mode}`);
    if (!n) return;
    mine.push({ n, f: S.vfo / 1e6, m: S.mode, bw: S.bw }); store.set('mine', mine); cat = 'Mine'; renderMemories();
  };
  $('search').oninput = renderList;
  $('scan').onclick = toggleScan;
  $('exp').onclick = () => download(new Blob([JSON.stringify(mine, null, 1)], { type: 'application/json' }), 'briswave_memories.json');
  $('imp').onclick = () => $('impFile').click();
  $('impFile').onchange = async e => {
    try {
      const list = JSON.parse(await e.target.files[0].text()).filter(m => typeof m.n === 'string' && m.f > 0 && MODES[m.m]);
      mine = mine.concat(list); store.set('mine', mine); cat = 'Mine'; renderMemories(); status(`Imported ${list.length} memories.`);
    } catch (x) { status('That file is not a BrisWave memory export.', true); }
    e.target.value = '';
  };
  initDab();
  $('external').onclick = async () => {
    await stop();
    let msg = 'Dongle released. Open AbracaDABra yourself.';
    try { const r = await fetch('/launch-dab', { method: 'POST', headers: { 'X-BrisWave': '1' } }); if (r.ok) msg = await r.text(); } catch (e) { /* opened as a file */ }
    status(msg);
  };
  const seen = new Set();
  for (const s of MEMORY_FILES.flatMap(f => f.sources)) {
    if (seen.has(s.url) || !/^https?:/.test(s.url)) continue;
    seen.add(s.url);
    const a = el('a', '', s.title); a.href = s.url; a.target = '_blank'; a.rel = 'noopener';
    const li = el('li'); li.append(a); $('sources').append(li);
  }
  renderMemories(); showSliders(); setVolume();
  $('rate').value = store.get('span', 1024000);
  setMode(S.mode, S.bw).then(() => { setFreq(S.vfo, true); resize(); });
  addEventListener('resize', resize);
}
init();
// tells the hidden local server that the app is still open
if (location.port === '8073') setInterval(() => fetch('/ping', { method: 'POST', headers: { 'X-BrisWave': '1' } }).catch(() => {}), 20000);
