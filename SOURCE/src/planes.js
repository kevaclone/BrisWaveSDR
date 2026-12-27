// Which picture to draw for an aircraft, and the pictures themselves. GPL-2.0-or-later.
const PLANES = (() => {
  let db = null, loading = null;
  function load(base64) {
    return loading || (loading = (async () => {
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const buf = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
      const len = new DataView(buf.buffer).getUint32(0), head = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + len)));
      const hex = new Uint32Array(head.n), value = new Uint16Array(head.n);
      for (let i = 0, p = 4 + len, q = p + 3 * head.n, k = 0; i < head.n; i++, p += 3, q += 2) {
        hex[i] = k += buf[p] << 16 | buf[p + 1] << 8 | buf[p + 2];
        value[i] = buf[q] << 8 | buf[q + 1];
      }
      db = { hex, value, types: head.types, regos: head.regos };
    })());
  }
  // facts about an ICAO type code such as B738, used when the online registry names the type
  function kind(code) {
    const t = db && code && db.types.find(x => x[0] === code);
    return t ? { type: t[0], desc: t[1], wtc: t[2] } : null;
  }
  const rego = icao => (db && db.regos[icao]) || ''; // Australian aircraft only
  function lookup(icao) {
    const k = parseInt(icao, 16);
    if (db) for (let a = 0, b = db.hex.length - 1; a <= b;) {
      const m = (a + b) >> 1;
      if (db.hex[m] === k) { const v = db.value[m], [type, desc, wtc] = db.types[v & 0x7fff]; return { type, desc, wtc, mil: v > 0x7fff }; }
      if (db.hex[m] < k) a = m + 1; else b = m - 1;
    }
    return { type: '', desc: '', wtc: '', mil: k >= 0x7cf800 && k <= 0x7cfaff }; // Australian Defence block
  }
  const FIGHTERS = /^(A4$|A10|AJET|AMX|EUFI|F4$|F5$|F14|F15|F16|F18|F22|F35|F104|FA18|GRIF|HAWK|J10|JF17|L39|L159|M2K|M346|MG\d|MIR|PC21|PC9|RFAL|SU\d|T38|T50|TEX2|TOR)/;
  // info from lookup(), category is what the aircraft itself broadcasts (A1 light ... A7 rotorcraft)
  function shape(info, category) {
    const { type, desc, wtc, mil } = info;
    const heli = desc ? desc[0] === 'H' || desc[0] === 'G' : category === 'A7';
    if (mil) return heli ? 'milheli' : FIGHTERS.test(type) || category === 'A6' ? 'fighter' : 'cargo';
    if (heli) return 'heli';
    if (desc[2] === 'J') return 'jet';
    if (desc) return desc[1] === '1' || (desc[2] === 'P' && wtc === 'L') || category === 'A1' ? 'light' : 'prop';
    if (category === 'A1' || category === 'B1' || category === 'B4') return 'light';
    return /^A[2-6]$/.test(category || '') ? 'jet' : undefined;
  }
  const NAMES = { jet: 'Jet', prop: 'Larger propeller aircraft', light: 'Light aircraft', heli: 'Helicopter', fighter: 'Military fighter/trainer', cargo: 'Military transport', milheli: 'Military helicopter' };
  // right-hand half of each outline, nose up; the left half is its mirror image
  const HALF = {
    jet: [[0, -15], [2, -12], [2.2, -4], [14, 4], [14, 7], [2.2, 3], [1.8, 9], [6, 12.5], [6, 14.5], [0, 13]],
    prop: [[0, -13], [2.2, -10], [2.4, -4], [5, -4], [5.5, -8], [7.5, -8], [8, -4], [15, -3], [15, 1], [2.4, 1], [1.6, 9], [6.5, 10], [6.5, 13], [0, 13]],
    light: [[0, -9], [1.8, -7], [1.8, -4], [11, -3.5], [11, 0.5], [1.6, 0.5], [1, 6], [4.5, 7], [4.5, 9.5], [0, 9]],
    fighter: [[0, -16], [1.5, -11], [2.5, -4], [3.5, -2], [11, 6], [11, 9], [3.5, 7.5], [3, 9], [7, 13], [7, 15], [2, 13.5], [0, 14]],
    cargo: [[0, -14], [3.5, -11], [3.8, -5], [8, -4], [8.5, -6.5], [10.5, -6.5], [11, -3], [17, -1], [17, 3], [3.8, 2], [3, 9], [9, 11.5], [9, 14.5], [0, 13]],
  };
  function draw(g, name, course, colour) {
    const mil = name === 'fighter' || name === 'cargo' || name === 'milheli';
    g.save();
    g.rotate((course || 0) * Math.PI / 180);
    g.lineJoin = 'round'; g.fillStyle = colour;
    const fill = () => { g.lineWidth = 3; g.strokeStyle = mil ? '#ffd60a' : '#fff'; g.stroke(); g.fill(); g.lineWidth = 0.8; g.strokeStyle = '#222'; g.stroke(); };
    g.beginPath();
    if (name === 'heli' || name === 'milheli') {
      g.ellipse(0, -2, 4.5, 8, 0, 0, 7); g.rect(-1.2, 4, 2.4, 11); g.rect(-5, 13, 10, 2.4); fill();
      for (const [width, c] of [[4, mil ? '#ffd60a' : '#fff'], [1.8, '#222']]) { // rotor blades
        g.lineWidth = width; g.strokeStyle = c; g.beginPath();
        g.moveTo(-11, -13); g.lineTo(11, 9); g.moveTo(11, -13); g.lineTo(-11, 9); g.stroke();
      }
    } else {
      const half = HALF[name];
      half.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](x, y));
      for (let i = half.length - 2; i > 0; i--) g.lineTo(-half[i][0], half[i][1]);
      g.closePath(); fill();
    }
    g.restore();
  }
  return { load, lookup, rego, kind, shape, draw, NAMES, ICONS: Object.keys(NAMES) };
})();
if (typeof module !== 'undefined') module.exports = PLANES;
