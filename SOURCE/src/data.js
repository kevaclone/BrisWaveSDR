/* ---------- data decoder windows ---------- */
const HOME = { lat: -27.1286, lon: 153.052, name: 'Beachmere' };
const PLACES = [['Brisbane', -27.47, 153.03], ['Airport', -27.384, 153.117], ['Redcliffe', -27.23, 153.11], ['Caboolture', -27.085, 152.951],
  ['Bribie Island', -27.06, 153.16], ['Caloundra', -26.8, 153.13], ['Maroochydore', -26.66, 153.09], ['Tangalooma', -27.18, 153.37], ['Gold Coast', -28.0, 153.43]];
const DATA = {
  adsb: { title: 'ADS-B aircraft', sub: '1090 MHz', gain: 49, map: 9, keep: 180e3, freqs: [],
    hint: 'Use a short antenna (about 7 cm each side) near a window or outside. Click a row to centre on that aircraft. Some transponders never send a position. Online lookup fetches the rego and type from adsbdb.com. ~ marks a distance estimated from one message. Icons show jet, larger propeller aircraft, light aircraft or helicopter; military ones have a yellow edge. An arrow means the type is not known. Colour shows height: orange below 5,000 ft, green below 20,000 ft, blue above.' },
  ais: { title: 'AIS ships', sub: '161.975 and 162.025 MHz', gain: 42, map: 10, keep: 1800e3, freqs: [],
    hint: 'Arrows: red cargo/tanker, blue passenger/fast, green pleasure/sail, teal fishing, orange working craft, purple not yet known. Orange diamond: buoy or beacon. Square: base station. Teal dot: weather. Red cross: emergency beacon. About 46 cm each side suits this band.' },
  aprs: { title: 'APRS amateur packet', sub: '', gain: 36, map: 9, keep: 7200e3, freqs: [[145.175, 'Australian APRS'], [439.1, 'VK4RSR Nambour UHF'], [145.825, 'ISS (during a pass)']],
    hint: 'Short bursts, sometimes a minute or more apart.' },
  acars: { title: 'ACARS airline messages', sub: '131.450 and 131.550 MHz', gain: 36, keep: 86400e3, freqs: [],
    hint: 'Short bursts from airliners. Quiet spells of several minutes are normal.' },
  sonde: { title: 'Weather balloons (RS41)', sub: '', gain: 42, map: 9, keep: 86400e3, freqs: 'tune',
    hint: 'Balloons only fly for an hour or two after each launch. The frequency varies: press Find while one is in the air (try soon after 9 am).' },
  dsc: { title: 'Marine DSC', sub: '156.525 MHz (channel 70)', gain: 36, map: 9, keep: 86400e3, freqs: [],
    hint: 'Digital distress alerts and calls between boats and shore. It is often quiet for hours. A red cross marks a distress position. This is not a safety watch: keep relying on VHF channel 16 and Marine Rescue.' },
  sensors: { title: '433 MHz sensors', sub: '433.92 MHz', gain: 36, keep: 86400e3, freqs: [],
    hint: 'Weather stations and thermometers nearby. Most send about once a minute. Only common types are decoded; others show as Unknown.' },
  sstv: { title: 'SSTV pictures', sub: '', gain: 36, keep: 86400e3, freqs: [[145.8, 'ISS (special events)'], [145.5, '2 m FM simplex'], [144.5, '2 m SSTV']],
    hint: 'A picture takes 1 to 2 minutes to arrive. The space station only sends them during announced events, and only while it is above your horizon.' },
};
const DEFAULT_MHZ = { aprs: 145.175, sonde: 401.5, dsc: 156.525, sensors: 433.92, sstv: 145.8 };
const km = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos(b.lat * Math.PI / 180)) * 111.2;
const tiles = new Map();

class MiniMap {
  constructor(win, canvas, zoom) {
    this.win = win; this.c = canvas; this.z = zoom; this.lat = HOME.lat; this.lon = HOME.lon; this.items = [];
    let drag = null;
    canvas.onpointerdown = e => { drag = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); };
    canvas.onpointerup = () => { drag = null; };
    canvas.onpointermove = e => {
      if (!drag) return;
      const [x, y] = this.project(this.lat, this.lon);
      this.unproject(x - (e.clientX - drag[0]), y - (e.clientY - drag[1]));
      drag = [e.clientX, e.clientY]; this.draw();
    };
    canvas.onwheel = e => { e.preventDefault(); this.zoom(e.deltaY < 0 ? 1 : -1); };
    win.addEventListener('resize', () => this.draw());
  }
  zoom(d) { this.z = Math.max(5, Math.min(17, this.z + d)); this.draw(); }
  centre(lat, lon) { this.lat = lat; this.lon = lon; this.draw(); }
  project(lat, lon) {
    const n = 256 * 2 ** this.z, s = Math.sin(lat * Math.PI / 180);
    return [(lon + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
  }
  unproject(x, y) {
    const n = 256 * 2 ** this.z;
    this.lon = x / n * 360 - 180; this.lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
  }
  tile(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let t = tiles.get(key);
    if (!t) {
      t = new Image(); t.onload = () => this.draw();
      t.src = `https://tile.openstreetmap.org/${key}.png`;
      tiles.set(key, t);
      if (tiles.size > 600) tiles.delete(tiles.keys().next().value);
    }
    return t.complete && t.naturalWidth ? t : null;
  }
  draw() {
    const c = this.c, w = c.width = c.clientWidth, h = c.height = c.clientHeight, g = c.getContext('2d');
    if (!w || !h) return;
    const [cx, cy] = this.project(this.lat, this.lon), ox = cx - w / 2, oy = cy - h / 2, n = 2 ** this.z;
    const at = (lat, lon) => { const [x, y] = this.project(lat, lon); return [x - ox, y - oy]; };
    g.fillStyle = '#aad3df'; g.fillRect(0, 0, w, h);
    let loaded = 0;
    for (let tx = Math.floor(ox / 256); tx <= (ox + w) / 256; tx++) for (let ty = Math.floor(oy / 256); ty <= (oy + h) / 256; ty++) {
      if (ty < 0 || ty >= n) continue;
      const t = this.tile(this.z, ((tx % n) + n) % n, ty);
      if (t) { g.drawImage(t, tx * 256 - ox, ty * 256 - oy); loaded++; }
    }
    g.font = '12px system-ui, sans-serif'; g.lineWidth = 1;
    const [hx, hy] = at(HOME.lat, HOME.lon), pxPerKm = Math.abs(at(HOME.lat + 1 / 111.2, HOME.lon)[1] - hy);
    g.strokeStyle = 'rgba(60,60,60,.45)'; g.fillStyle = '#222';
    for (const r of [5, 10, 25, 50, 100, 200, 400]) {
      const px = r * pxPerKm;
      if (px < 40 || px > Math.max(w, h)) continue;
      g.beginPath(); g.arc(hx, hy, px, 0, 7); g.stroke(); g.fillText(r + ' km', hx + 3, hy - px - 3);
    }
    if (!loaded) for (const [name, lat, lon] of PLACES) { const [x, y] = at(lat, lon); g.fillRect(x - 2, y - 2, 4, 4); g.fillText(name, x + 5, y + 4); }
    g.fillStyle = '#d00'; g.beginPath(); g.arc(hx, hy, 5, 0, 7); g.fill(); g.fillText(HOME.name, hx + 8, hy + 4);
    for (const it of this.items) {
      if (it.track && it.track.length > 1) {
        g.strokeStyle = it.colour; g.lineWidth = 2; g.beginPath();
        it.track.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](...at(p[0], p[1])));
        g.stroke();
      }
      const [x, y] = at(it.lat, it.lon);
      g.save(); g.translate(x, y);
      g.fillStyle = it.colour; g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath();
      if (it.shape === 'square') g.rect(-6, -6, 12, 12);
      else if (it.shape === 'diamond') { g.moveTo(0, -8); g.lineTo(8, 0); g.lineTo(0, 8); g.lineTo(-8, 0); g.closePath(); }
      else if (it.shape === 'alert') g.arc(0, 0, 12, 0, 7);
      else if (PLANES.NAMES[it.shape]) { PLANES.draw(g, it.shape, it.course, it.colour); g.beginPath(); }
      else if (it.shape === 'weather' || it.course === undefined) g.arc(0, 0, 6, 0, 7);
      else { g.rotate(it.course * Math.PI / 180); g.moveTo(0, -10); g.lineTo(6, 8); g.lineTo(0, 4); g.lineTo(-6, 8); g.closePath(); }
      if (!PLANES.NAMES[it.shape]) { g.fill(); g.stroke(); }
      if (it.shape === 'alert') { g.lineWidth = 3; g.beginPath(); g.moveTo(-7, 0); g.lineTo(7, 0); g.moveTo(0, -7); g.lineTo(0, 7); g.stroke(); }
      g.restore();
      const tw = g.measureText(it.label).width;
      g.fillStyle = 'rgba(255,255,255,.85)'; const dx = PLANES.NAMES[it.shape] ? 8 : 0;
      g.fillRect(x + 9 + dx, y - 8, tw + 6, 16);
      g.fillStyle = '#111'; g.fillText(it.label, x + 12 + dx, y + 4);
    }
    g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(w - 196, h - 18, 196, 18);
    g.fillStyle = '#111'; g.fillText('© OpenStreetMap contributors', w - 190, h - 5);
  }
}

const dataWins = {};
const clock = t => new Date(t).toLocaleTimeString('en-AU', { hour12: false });
const num = (v, d = 0) => v === undefined ? '' : v.toFixed(d);
function themeCss() {
  const cs = getComputedStyle(document.documentElement);
  return ['--bg', '--panel', '--panel2', '--text', '--dim', '--a1', '--a2', '--a3', '--line'].map(v => `${v}:${cs.getPropertyValue(v)}`).join(';');
}
function buildWindow(type, win) {
  const t = DATA[type], d = win.document;
  d.open();
  d.write(`<!doctype html><meta charset="utf-8"><title>${t.title} - BrisWave</title><style>:root{${themeCss()}}
body{margin:0;height:100vh;display:flex;flex-direction:column;background:var(--bg);color:var(--text);font:14px system-ui,sans-serif}
header{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 12px;background:var(--panel);border-bottom:3px solid var(--a1)}
h1{font-size:17px;margin:0;color:var(--a1)}button,select,input{font:inherit;color:var(--text);background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:4px 9px}
input{width:7em}#status{flex:1 1 200px;color:var(--dim)}#hint{margin:0;padding:4px 12px;color:var(--dim);font-size:12px}
#map{flex:3 1 0;min-height:150px;width:100%;touch-action:none;cursor:grab}#rows{flex:2 1 0;overflow:auto;min-height:100px}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:3px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{position:sticky;top:0;background:var(--panel2);color:var(--a2)}tr[data-k]{cursor:pointer}td.wrap{white-space:pre-wrap;word-break:break-word;font-family:Consolas,monospace}
figure{display:inline-block;margin:8px;vertical-align:top}figure canvas{display:block;width:min(640px,94vw);height:auto;background:#000;border:1px solid var(--line)}figcaption{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:4px 0}</style>
<header><h1>${t.title}</h1><span>${t.sub}</span><span id="tune"></span><label>Gain <select id="gain"></select></label>
${type === 'adsb' ? '<label title="Sends each aircraft\'s address to adsbdb.com to get its registration and type"><input type="checkbox" id="online" style="width:auto"> Online lookup</label>' : ''}<button id="run"></button>${t.map ? '<button id="in">+</button><button id="out">−</button><button id="home">Home</button>' : ''}
<button id="clear">Clear</button>${type === 'sstv' ? '' : '<button id="save">Save CSV</button>'}<span id="status"></span></header><p id="hint">${t.hint}</p>
${t.map ? '<canvas id="map"></canvas>' : ''}<div id="rows"></div>`);
  d.close();
  const $d = id => d.getElementById(id);
  const w = { type, win, t, $d, items: new Map(), msgs: 0, level: -99, gain: store.get('gain_' + type, t.gain), freq: store.get('freq_' + type, DEFAULT_MHZ[type]), dirty: true, finding: false };
  for (const v of [-1, 9, 17, 23, 30, 36, 42, 45, 49]) { const o = d.createElement('option'); o.value = v; o.textContent = v < 0 ? 'auto' : v + ' dB'; $d('gain').append(o); }
  $d('gain').value = w.gain;
  $d('gain').onchange = e => { w.gain = +e.target.value; store.set('gain_' + type, w.gain); if (isLive(type) && sdr) sdr.setGain(w.gain < 0 ? null : w.gain * 10); };
  const retune = f => { w.freq = f; store.set('freq_' + type, f); if (isLive(type)) enterData(type); };
  if (Array.isArray(t.freqs) && t.freqs.length) {
    const sel = d.createElement('select');
    for (const [f, name] of t.freqs) { const o = d.createElement('option'); o.value = f; o.textContent = `${f.toFixed(3)} ${name}`; sel.append(o); }
    sel.value = w.freq; sel.onchange = () => retune(+sel.value); $d('tune').append(sel);
  } else if (t.freqs === 'tune') {
    const inp = d.createElement('input'); inp.type = 'number'; inp.step = 0.01; inp.min = 400; inp.max = 406; inp.value = w.freq; inp.id = 'freq';
    inp.onchange = () => { if (+inp.value >= 400 && +inp.value <= 406) retune(+inp.value); };
    const find = d.createElement('button'); find.textContent = 'Find'; find.id = 'find'; find.onclick = () => findSonde(w);
    $d('tune').append(inp, ' MHz ', find);
  }
  if ($d('online')) { $d('online').checked = store.get('online_adsb', true); $d('online').onchange = e => { store.set('online_adsb', e.target.checked); w.dirty = true; }; }
  $d('run').onclick = () => isLive(type) ? leaveData() : enterData(type);
  $d('clear').onclick = () => { w.items.clear(); w.dirty = true; if (type === 'sstv') { $d('rows').textContent = ''; w.pic = null; } };
  if ($d('save')) $d('save').onclick = () => saveCsv(w);
  if (t.map) {
    w.map = new MiniMap(win, $d('map'), t.map);
    $d('in').onclick = () => w.map.zoom(1); $d('out').onclick = () => w.map.zoom(-1);
    $d('home').onclick = () => w.map.centre(HOME.lat, HOME.lon);
  }
  $d('rows').onclick = e => {
    const tr = e.target.closest('tr[data-k]'), it = tr && w.items.get(tr.dataset.k);
    if (it && it.lat !== undefined && w.map) w.map.centre(it.lat, it.lon);
  };
  return w;
}
const isLive = type => !!dataSes && dataSes.type === type;
function openDecoder(type) {
  let w = dataWins[type];
  if (!w || w.win.closed) {
    const win = window.open('', 'briswave_' + type, 'width=1000,height=720');
    if (!win) return status('The browser blocked the new window. Allow pop-ups for this page and try again.', true);
    w = dataWins[type] = buildWindow(type, win);
  }
  w.win.focus();
  if (type === 'adsb') PLANES.load(AIRCRAFT_DB).then(() => { w.dirty = true; }).catch(e => { w.note = 'aircraft register not loaded: ' + e.message; });
  enterData(type);
}
/* One dongle means one job at a time: the newest decoder takes over from the radio. */
let dataChain = Promise.resolve();
const queueData = fn => (dataChain = dataChain.then(fn).catch(e => status('Decoder: ' + e.message, true)));
function enterData(type) {
  return queueData(async () => {
    const w = dataWins[type];
    if (!w || w.win.closed) return;
    stopScan(); stopDabScan();
    if (running !== 'usb') { status('Press Start dongle to use the decoders.', true); dataSes = { type, waiting: true }; return renderData(true); }
    const t = DEC.TYPES[type], freq = w.freq * 1e6;
    dataSes = { type };
    if (node) node.port.postMessage('flush');
    await sdr.setRate(t.rate); fsActual = sdr.rate;
    centre = t.centre(freq);
    await sdr.tune(centre);
    await sdr.setGain(w.gain < 0 ? null : w.gain * 10);
    clearFall(); sendConfig();
    worker.postMessage({ cmd: 'data', type, freq });
    status(`Dongle is decoding ${w.t.title}. Tune the radio to take it back.`);
    renderData(true);
  });
}
function leaveData() {
  if (!dataSes) return dataChain;
  return queueData(async () => {
    if (!dataSes) return;
    dataSes = null;
    worker.postMessage({ cmd: 'data', type: null });
    if (sdr) { await sdr.setRate(S.rate); fsActual = sdr.rate; await sdr.setGain(gainTenths()); } else fsActual = S.rate;
    setFreq(S.vfo, true);
    renderData(true);
  });
}
function onPicture(w, x) {
  const d = w.win.document;
  if (x.image === 'start') {
    const fig = d.createElement('figure'), cap = d.createElement('figcaption'), name = d.createElement('span'), save = d.createElement('button'), c = d.createElement('canvas');
    c.width = x.w; c.height = x.h;
    name.textContent = `${clock(Date.now())} · ${x.name}`; save.textContent = 'Save picture';
    const file = `briswave_sstv_${Date.now()}.png`;
    save.onclick = () => c.toBlob(b => download(b, file));
    cap.append(name, save); fig.append(c, cap); w.$d('rows').prepend(fig);
    while (w.$d('rows').children.length > 20) w.$d('rows').lastChild.remove();
    w.pic = c.getContext('2d'); w.pictures = (w.pictures || 0) + 1;
  } else if (x.image === 'row' && w.pic) {
    w.pic.putImageData(new w.win.ImageData(new w.win.Uint8ClampedArray(x.px), x.px.length / 4, 1), 0, x.y);
  } else if (x.image === 'end') w.pic = null;
}
function onData(m) {
  const w = dataWins[m.type];
  if (!w || !isLive(m.type)) return;
  w.level = m.level; w.msgs += m.count; w.clip = m.clip;
  const now = Date.now();
  for (const x of m.items) {
    if (m.type === 'sstv') { onPicture(w, x); continue; }
    w.dirty = true;
    if (m.type === 'dsc') { // calls are often repeated: one row each, with a count
      const key = JSON.stringify([x.format, x.from, x.to, x.casualty, x.category, x.detail]), old = w.items.get(key);
      w.items.set(key, { ...x, t: now, times: (old && now - old.t < 600e3 ? old.times : 0) + 1 });
      continue;
    }
    if (m.type === 'sensors') {
      const key = [x.model, x.id, x.channel, x.id === undefined ? x.info : ''].join(' '), old = w.items.get(key);
      w.items.set(key, { ...x, t: now, times: (old ? old.times : 0) + 1 });
      continue;
    }
    if (m.type === 'acars' || m.type === 'aprs') w.items.set(String(w.serial = (w.serial || 0) + 1), { ...x, t: now });
    let key = m.type === 'adsb' ? x.icao : m.type === 'ais' ? x.mmsi : m.type === 'sonde' ? x.id : null;
    if (m.type === 'aprs') { if (x.lat === undefined) continue; key = 'p:' + (x.object || x.from); }
    if (key === null) continue;
    const old = w.items.get(key) || { track: [] };
    const it = { ...old, ...x, t: now, pos: m.type === 'aprs' };
    if (x.lat !== undefined) {
      if (old.approx && !x.approx) it.track = []; // drop the estimate's trail once confirmed
      const last = it.track[it.track.length - 1];
      if (!last || last[0] !== x.lat || last[1] !== x.lon) it.track = [...it.track.slice(-600), [x.lat, x.lon]];
    }
    w.items.set(key, it);
  }
  while (w.items.size > 1500) w.items.delete(w.items.keys().next().value);
}
const COLUMNS = {
  adsb: [['Flight', x => x.flight], ['Rego', x => plane(x).reg], ['ICAO', x => x.icao], ['Type', x => planeText(x)], ['Altitude ft', x => num(x.alt)], ['Speed kt', x => num(x.speed)], ['Heading', x => num(x.course)], ['Climb ft/min', x => num(x.climb)], ['Squawk', x => x.squawk], ['km', x => x.lat === undefined ? 'no position' : (x.approx ? '~' : '') + num(km(x, HOME))], ['Msgs', x => x.msgs], ['Heard', x => clock(x.t)]],
  ais: [['Name', x => x.name], ['MMSI', x => x.mmsi], ['Kind', x => x.shipType || x.kind || (x.weather ? 'Weather station' : x.text ? 'Safety message' : x.other ? 'Message type ' + x.other : '')], ['Status', x => x.status], ['Speed kt', x => num(x.speed, 1)], ['Course', x => num(x.course)], ['Destination', x => x.destination], ['Report', x => [x.text && '⚠ ' + x.text, x.weather].filter(Boolean).join(' · '), 'wrap'], ['km', x => x.lat === undefined ? '' : num(km(x, HOME), 1)], ['Heard', x => clock(x.t)]],
  aprs: [['Time', x => clock(x.t)], ['From', x => x.from], ['Via', x => x.via], ['Message', x => x.info, 'wrap']],
  acars: [['Time', x => clock(x.t)], ['MHz', x => (x.freq / 1e6).toFixed(3)], ['Aircraft', x => x.reg], ['Flight', x => x.flight], ['Label', x => x.label], ['Text', x => x.text, 'wrap']],
  dsc: [['Time', x => clock(x.t)], ['Call', x => (x.distress ? '⚠ ' : '') + x.kind], ['Category', x => x.category], ['From (MMSI)', x => x.from], ['To', x => x.to], ['Casualty', x => x.casualty], ['Details', x => [x.detail, x.time].filter(Boolean).join(', '), 'wrap'], ['Position', x => x.lat === undefined ? '' : `${x.lat.toFixed(4)}, ${x.lon.toFixed(4)}`], ['km', x => x.lat === undefined ? '' : num(km(x, HOME), 1)], ['Times', x => x.times]],
  sensors: [['Sensor', x => x.model], ['ID', x => x.id], ['Channel', x => x.channel], ['Temperature °C', x => num(x.temperature, 1)], ['Humidity %', x => num(x.humidity)], ['Wind m/s', x => num(x.wind, 1)], ['Gust m/s', x => num(x.gust, 1)], ['Direction', x => num(x.direction)], ['Rain mm', x => num(x.rain, 1)], ['Pressure hPa', x => num(x.pressure, 1)], ['Battery', x => x.battery], ['Details', x => x.info, 'wrap'], ['Msgs', x => x.times], ['Heard', x => clock(x.t)]],
  sonde: [['Sonde', x => x.id], ['Frame', x => x.frame], ['Altitude m', x => num(x.alt)], ['Climb m/s', x => num(x.climb, 1)], ['Speed km/h', x => x.speed === undefined ? '' : num(x.speed * 3.6)], ['Latitude', x => num(x.lat, 5)], ['Longitude', x => num(x.lon, 5)], ['km', x => x.lat === undefined ? '' : num(km(x, HOME), 1)], ['Heard', x => clock(x.t)]],
};
/* Registration and type come from the online registry (adsbdb.com); the built-in register fills the
   gaps and says which aircraft are military. Owner names are deliberately not kept. */
const registry = { cache: store.get('registry', {}), queue: new Set(), busy: false, wait: 0, error: '' };
const fresh = r => r && Date.now() - r.t < (r.reg ? 30 : 1) * 86400e3;
async function registryStep() {
  const hex = registry.queue.values().next().value;
  if (!hex || registry.busy || Date.now() < registry.wait || !store.get('online_adsb', true)) return;
  registry.busy = true;
  try {
    const res = await fetch('https://api.adsbdb.com/v0/aircraft/' + encodeURIComponent(hex), { signal: AbortSignal.timeout(8000) });
    if (!res.ok && res.status !== 404) throw new Error('status ' + res.status);
    const a = res.ok ? (await res.json()).response.aircraft : {};
    registry.cache[hex] = { t: Date.now(), reg: a.registration || '', code: a.icao_type || '', model: [a.manufacturer, a.type].filter(Boolean).join(' ') };
    const keys = Object.keys(registry.cache);
    if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete registry.cache[k];
    store.set('registry', registry.cache);
    registry.queue.delete(hex); registry.error = '';
    for (const w of Object.values(dataWins)) if (w.type === 'adsb') w.dirty = true;
  } catch (e) { registry.wait = Date.now() + 60e3; registry.error = 'online lookup not reachable'; }
  registry.busy = false;
}
function plane(x) {
  const hex = x.icao, r = registry.cache[hex];
  if (!fresh(r)) registry.queue.add(hex);
  const local = PLANES.lookup(hex), known = r && PLANES.kind(r.code), info = known ? { ...local, ...known } : local;
  return { reg: (r && r.reg) || PLANES.rego(hex), model: r ? r.model : '', type: info.type || (r && r.code) || '', shape: PLANES.shape(info, x.category) };
}
function planeText(x) {
  const p = plane(x);
  return [p.model || p.type, PLANES.NAMES[p.shape]].filter(Boolean).join(' · ');
}
/* AIS map symbols: arrows are vessels, other shapes are fixed stations and alerts. */
function aisSymbol(x) {
  if (x.distress) return { shape: 'alert', colour: '#e00000' };
  if (x.weather) return { shape: 'weather', colour: '#0b7285' };
  if (x.kind === 'Navigation aid') return { shape: 'diamond', colour: '#f08c00' };
  if (x.kind === 'Base station') return { shape: 'square', colour: '#343a40' };
  const s = x.shipType || '';
  const colour = s === 'Cargo' || s === 'Tanker' ? '#c92a2a' : s === 'Passenger' || s === 'High-speed craft' ? '#1c64d9' :
    s === 'Pleasure craft' || s === 'Sailing' ? '#2f9e44' : s === 'Fishing' ? '#087f8c' : s ? '#d9480f' : '#5f3dc4';
  return { colour };
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const listed = w => [...w.items].filter(([k]) => !(w.type === 'aprs' && k.startsWith('p:'))).sort((a, b) => !!b[1].distress - !!a[1].distress || b[1].t - a[1].t);
function renderData(force) {
  for (const w of Object.values(dataWins)) {
    if (w.win.closed) continue;
    const live = isLive(w.type), waiting = live && dataSes.waiting;
    w.$d('run').textContent = live ? 'Pause' : 'Resume';
    const alerts = [...w.items.values()].filter(x => x.distress || x.text && /SART|MOB|EPIRB|MAYDAY|DISTRESS/i.test(x.text)).length;
    w.$d('status').textContent = waiting ? 'Waiting: press Start dongle in the main window' : !live ? 'Paused (the dongle is doing something else)' :
      `${w.type === 'adsb' ? [...w.items.values()].filter(x => x.lat !== undefined).length + ' of ' + w.items.size + ' aircraft on the map · ' : ''}${alerts ? (w.type === 'dsc' ? '⚠ DISTRESS CALL HEARD - see the table · ' : '⚠ EMERGENCY BEACON OR DISTRESS TEXT HEARD - see the table · ') : ''}Listening · ${w.type === 'sstv' ? (w.pictures || 0) + ' pictures' + (w.pic ? ' · receiving one now' : '') : w.msgs + ' messages'} · ${w.type === 'adsb' ? 'strongest' : 'signal'} ${w.level > -99 ? w.level.toFixed(0) + ' dB' : '-'}${w.clip > 0.001 ? ' · OVERLOADED, lower the gain' : ''}${sdr && sdr.locked === false ? ' · TUNER NOT LOCKED on this frequency' : ''}${dropped ? ' · skipped ' + dropped : ''}${w.note ? ' · ' + w.note : ''}${w.type === 'adsb' && registry.error ? ' · ' + registry.error : ''}`;
    const now = Date.now();
    for (const [k, x] of w.items) if (now - x.t > w.t.keep) { w.items.delete(k); w.dirty = true; }
    if (w.type === 'sstv' || !w.dirty && !force) continue;
    w.dirty = false;
    const cols = COLUMNS[w.type];
    w.$d('rows').innerHTML = '<table><tr>' + cols.map(c => `<th>${c[0]}</th>`).join('') + '</tr>' + listed(w).slice(0, 300).map(([k, x]) =>
      `<tr data-k="${esc(w.type === 'aprs' ? 'p:' + (x.object || x.from) : k)}">` + cols.map(c => `<td class="${c[2] || ''}">${esc(c[1](x))}</td>`).join('') + '</tr>').join('') + '</table>';
    if (!w.map) continue;
    w.map.items = [...w.items].filter(([k, x]) => x.lat !== undefined && (w.type !== 'aprs' || k.startsWith('p:'))).map(([, x]) => ({
      lat: x.lat, lon: x.lon, track: x.track, course: w.type === 'sonde' ? undefined : x.course,
      colour: w.type === 'adsb' ? (x.alt < 5000 ? '#e8590c' : x.alt < 20000 ? '#2f9e44' : '#1c64d9') : '#d6336c',
      label: w.type === 'adsb' ? `${x.flight || plane(x).reg || x.icao}${x.alt === undefined ? '' : ' ' + Math.round(x.alt / 100) * 100}` : w.type === 'ais' ? x.name || x.mmsi : w.type === 'sonde' ? `${x.id} ${Math.round(x.alt)} m` : w.type === 'dsc' ? x.casualty || x.from : x.object || x.from,
      ...(w.type === 'adsb' ? { shape: plane(x).shape } : w.type === 'ais' ? aisSymbol(x) : w.type === 'dsc' ? (x.distress ? { shape: 'alert', colour: '#e00000' } : {}) : {}),
    }));
    w.map.draw();
  }
}
function saveCsv(w) {
  const cols = COLUMNS[w.type], q = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s) && isNaN(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const rows = [cols.map(c => c[0]), ...listed(w).map(([, x]) => cols.map(c => c[1](x)))];
  download(new Blob(['\ufeff' + rows.map(r => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' }), `briswave_${w.type}_${Date.now()}.csv`);
}
/* Look for a sonde: collect carriers across 400-406 MHz, then try to decode each one. */
async function findSonde(w) {
  if (w.finding) { w.finding = false; return; }
  if (running !== 'usb') { w.note = 'start the dongle first'; return; }
  w.finding = true; w.$d('find').textContent = 'Stop';
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const active = () => w.finding && !w.win.closed && isLive('sonde') && running === 'usb';
  await enterData('sonde');
  const peaks = [];
  for (let c = 400.4; c < 406 && active(); c += 0.8) {
    w.note = `searching ${c.toFixed(1)} MHz`;
    centre = c * 1e6; await sdr.tune(centre); sendConfig();
    await wait(400);
    let max = null;
    for (let i = 0; i < 12 && active(); i++) { await wait(80); if (lastSpec) max = max ? max.map((v, k) => Math.max(v, lastSpec[k])) : Float32Array.from(lastSpec); }
    if (!max) continue;
    const floor = Float32Array.from(max).sort()[max.length >> 1], n = max.length;
    for (let k = Math.round(n * 0.08); k < n * 0.92; k++) {
      if (max[k] < floor + 12 || Math.abs(k - n / 2) < 3) continue;
      const f = (centre + (k - n / 2) * fsActual / n) / 1e6, near = peaks.find(p => Math.abs(p.f - f) < 0.015);
      if (!near) peaks.push({ f, v: max[k] - floor }); else if (max[k] - floor > near.v) Object.assign(near, { f, v: max[k] - floor });
    }
  }
  let found = null;
  for (const p of peaks.sort((a, b) => b.v - a.v).slice(0, 12)) {
    if (!active()) break;
    w.freq = Math.round(p.f * 200) / 200; w.$d('freq').value = w.freq;
    w.note = `trying ${w.freq.toFixed(3)} MHz`;
    const before = w.msgs;
    await enterData('sonde'); await wait(2500);
    if (w.msgs > before) { found = w.freq; break; }
  }
  w.finding = false;
  if (w.win.closed) return;
  w.$d('find').textContent = 'Find';
  if (found) { store.set('freq_sonde', found); w.note = `found one on ${found.toFixed(3)} MHz`; }
  else w.note = 'no balloon heard; try again during a flight';
}
setInterval(() => {
  if (dataSes && (!dataWins[dataSes.type] || dataWins[dataSes.type].win.closed)) { delete dataWins[dataSes.type]; leaveData(); }
  renderData(false);
  registryStep();
}, 1000);
addEventListener('beforeunload', () => Object.values(dataWins).forEach(w => w.win.close()));
document.querySelectorAll('[data-dec]').forEach(b => b.onclick = () => openDecoder(b.dataset.dec));
