// Builds the world map used by the game from Natural Earth data (via world-atlas).
// Output: public/map.bin (1 byte per tile) and public/map.json (size + nation spawn points).
//
// Tile byte layout:
//   bits 0-1  terrain type: 0 water, 1 plains, 2 highland, 3 mountain
//   bits 2-3  biome (land only): 0 temperate, 1 desert, 2 snow/tundra
//   bits 4-7  shade 0..15 (land: elevation detail, water: depth)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { feature } from 'topojson-client';

const require = createRequire(import.meta.url);
const topo = require('world-atlas/countries-50m.json');

const W = 1000;
const LAT_TOP = 74, LAT_BOTTOM = -56;
const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const Y_TOP = merc(LAT_TOP), Y_BOT = merc(LAT_BOTTOM);
const H = Math.round((W * (Y_TOP - Y_BOT)) / (2 * Math.PI));
const projX = (lon) => ((lon + 180) / 360) * W;
const projY = (lat) => ((Y_TOP - merc(Math.max(-85, Math.min(85, lat)))) / (Y_TOP - Y_BOT)) * H;
const N = W * H;
console.log('map size', W, H);

// ---------- rasterise countries ----------
const countries = feature(topo, topo.objects.countries).features;
const country = new Int16Array(N).fill(-1);
const names = [];
countries.forEach((f, ci) => {
  names[ci] = f.properties.name;
  const g = f.geometry;
  if (!g) return;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  for (const poly of polys) {
    const edges = [];
    let minY = Infinity, maxY = -Infinity;
    // polygons crossing the antimeridian are unwrapped (lon += 360) and wrapped back when filling
    let crosses = false;
    for (const ring of poly) for (let i = 0; i < ring.length - 1; i++) if (Math.abs(ring[i][0] - ring[i + 1][0]) > 180) crosses = true;
    const lonOf = (l) => (crosses && l < 0 ? l + 360 : l);
    for (const ring of poly) {
      for (let i = 0; i < ring.length - 1; i++) {
        const x1 = projX(lonOf(ring[i][0])), y1 = projY(ring[i][1]);
        const x2 = projX(lonOf(ring[i + 1][0])), y2 = projY(ring[i + 1][1]);
        edges.push([x1, y1, x2, y2]);
        minY = Math.min(minY, y1, y2); maxY = Math.max(maxY, y1, y2);
      }
    }
    const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(H - 1, Math.ceil(maxY));
    for (let y = y0; y <= y1; y++) {
      const yc = y + 0.5;
      const xs = [];
      for (const [ax, ay, bx, by] of edges) {
        if ((ay <= yc && by > yc) || (by <= yc && ay > yc)) xs.push(ax + ((yc - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.max(0, Math.ceil(xs[k] - 0.5)), xb = Math.min(2 * W - 1, Math.floor(xs[k + 1] - 0.5));
        for (let x = xa; x <= xb; x++) country[y * W + (x % W)] = ci;
      }
    }
  }
});

// Remove single-tile specks of water inside land and land specks in sea (keeps coasts clean)
for (let pass = 0; pass < 2; pass++) {
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    let land = 0, last = -1;
    for (const j of [i - 1, i + 1, i - W, i + W]) if (country[j] >= 0) { land++; last = country[j]; }
    if (country[i] < 0 && land === 4) country[i] = last;
  }
}

const isLand = (i) => country[i] >= 0;

// ---------- noise ----------
function hash(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, s) {
  let t = 0, amp = 0.5, f = 1;
  for (let o = 0; o < 5; o++) { t += amp * vnoise(x * f, y * f, s + o); amp *= 0.5; f *= 2; }
  return t;
}

// ---------- mountains (lon,lat polylines; width in degrees; height 0..1) ----------
const ranges = [
  [[[73, 35], [78, 32], [84, 28.5], [88, 27.8], [92, 28], [95, 29]], 2.2, 1.0],
  [[[80, 33], [86, 32], [92, 32], [98, 33], [92, 35], [84, 35], [80, 33]], 3.5, 0.82],
  [[[78, 36], [86, 36], [95, 35.5]], 1.5, 0.9],
  [[[66, 35], [70, 36.5], [74, 38], [77, 36]], 2, 0.95],
  [[[70, 41], [76, 42], [82, 43], [88, 43.5]], 1.6, 0.75],
  [[[86, 49], [90, 49], [96, 47]], 1.5, 0.6],
  [[[96, 48], [100, 47], [104, 47]], 2, 0.5],
  [[[100, 27], [102, 30], [103, 33]], 2, 0.7],
  [[[-75, 10], [-73, 5], [-77, 0], [-79, -5], [-75, -12], [-70, -16], [-68, -22], [-69, -28], [-70, -33], [-71, -38], [-72, -44], [-73, -50]], 1.8, 1.0],
  [[[-69, -15], [-67, -20]], 3, 0.8],
  [[[-150, 62], [-140, 60], [-130, 57], [-123, 52], [-116, 48], [-112, 44], [-108, 40], [-106, 36], [-108, 32]], 3, 0.75],
  [[[-152, 62], [-146, 61.5], [-141, 61]], 1.5, 0.85],
  [[[-115, 40], [-110, 37]], 3, 0.5],
  [[[-108, 30], [-104, 25], [-100, 20], [-97, 17]], 2, 0.6],
  [[[-102, 23]], 3, 0.45],
  [[[-85, 34], [-80, 37], [-77, 40], [-73, 43], [-69, 46]], 1.5, 0.4],
  [[[6, 44], [7, 46], [10, 46.5], [13, 47], [15, 47]], 1, 0.85],
  [[[-1, 43], [2, 42.6]], 0.8, 0.7],
  [[[-4, 40]], 3, 0.35],
  [[[18, 49], [22, 49], [25, 47], [26, 45.5], [23, 45]], 1, 0.5],
  [[[19, 43], [21, 42], [23, 41.5]], 1.3, 0.45],
  [[[11, 44], [13, 42.5], [16, 40]], 0.6, 0.4],
  [[[38, 44], [42, 43], [46, 42], [49, 41]], 1, 0.85],
  [[[45, 37], [48, 33], [52, 30], [56, 28], [60, 30], [62, 33]], 2.5, 0.65],
  [[[30, 39], [35, 39], [40, 39], [43, 39.5]], 2, 0.55],
  [[[59, 68], [60, 62], [59, 56], [58, 52]], 1.2, 0.45],
  [[[6, 59], [9, 62], [13, 65], [17, 68], [21, 69.5]], 2, 0.55],
  [[[-9, 30.5], [-5, 32.5], [0, 34], [5, 35.5], [9, 36]], 1.2, 0.6],
  [[[37, 8], [38.5, 10], [39, 13]], 3, 0.8],
  [[[36, -3], [35, 0], [30, -1], [29, -6], [33, -9]], 1.8, 0.55],
  [[[27, -31], [29.5, -29], [31, -26]], 1.5, 0.55],
  [[[145, -15], [147, -20], [150, -27], [150, -32], [148, -36], [146, -38]], 1.5, 0.45],
  [[[167, -46], [170, -43.5], [173, -41]], 1, 0.8],
  [[[131, 32], [135, 34.5], [138, 36], [140, 39], [141, 42], [143, 43.5]], 1, 0.55],
  [[[-45, -15], [-43, -20], [-48, -22]], 3, 0.35],
  [[[-64, 5], [-60, 5]], 2, 0.4],
  [[[5, 23], [18, 21]], 1.5, 0.5],
  [[[39, 25], [42, 20], [44, 15]], 1.5, 0.55],
  [[[-42, 64], [-40, 72], [-40, 78]], 5, 0.85],
  [[[160, 56], [158, 53]], 1, 0.6],
  [[[128, 67], [135, 64], [142, 62]], 2, 0.5],
  [[[-18, 64.8]], 1, 0.5],
  [[[47, -14], [47, -20], [46, -24]], 1.2, 0.45],
  [[[137, -4], [141, -4.5], [145, -6]], 1.5, 0.75],
  [[[116, 4], [115, 1]], 1, 0.45],
  [[[96, 4], [101, -1], [104, -4]], 0.8, 0.5],
  [[[98, 22], [100, 18], [104, 15], [107, 13]], 1.5, 0.35],
  [[[74, 17], [76, 11]], 0.8, 0.4],
  [[[77, 18]], 4, 0.3],
];
const deserts = [
  [-17, 15, 35, 32], [35, 13, 60, 32], [55, 25, 70, 35], [68, 24, 75, 30], [75, 36, 112, 46],
  [115, -32, 141, -19], [12, -28, 25, -18], [-118, 28, -103, 37], [-72, -28, -68, -16], [-72, -50, -65, -40], [50, 38, 66, 46],
];

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l = dx * dx + dy * dy;
  let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = ax + t * dx - px, qy = ay + t * dy - py;
  return Math.sqrt(qx * qx + qy * qy);
}

// distance from coast (land tiles) — used for inland elevation and nation placement
function bfsDist(seedFn, passFn) {
  const d = new Int32Array(N).fill(-1);
  const q = new Int32Array(N);
  let h = 0, t = 0;
  for (let i = 0; i < N; i++) if (seedFn(i)) { d[i] = 0; q[t++] = i; }
  while (h < t) {
    const i = q[h++];
    const x = i % W, y = (i / W) | 0;
    const nb = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1];
    for (const j of nb) if (j >= 0 && d[j] < 0 && passFn(j, i)) { d[j] = d[i] + 1; q[t++] = j; }
  }
  return d;
}
const coastDist = bfsDist((i) => !isLand(i), (j) => isLand(j));
// approximate euclidean distance from land for smooth ocean depth (chamfer 3-4)
const seaDist = new Float32Array(N);
for (let i = 0; i < N; i++) seaDist[i] = isLand(i) ? 0 : 1e9;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = y * W + x; let v = seaDist[i];
  if (x > 0) v = Math.min(v, seaDist[i - 1] + 3);
  if (y > 0) { v = Math.min(v, seaDist[i - W] + 3); if (x > 0) v = Math.min(v, seaDist[i - W - 1] + 4); if (x < W - 1) v = Math.min(v, seaDist[i - W + 1] + 4); }
  seaDist[i] = v;
}
for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
  const i = y * W + x; let v = seaDist[i];
  if (x < W - 1) v = Math.min(v, seaDist[i + 1] + 3);
  if (y < H - 1) { v = Math.min(v, seaDist[i + W] + 3); if (x < W - 1) v = Math.min(v, seaDist[i + W + 1] + 4); if (x > 0) v = Math.min(v, seaDist[i + W - 1] + 4); }
  seaDist[i] = v;
}
for (let i = 0; i < N; i++) seaDist[i] /= 3;

const unprojLat = (y) => {
  const m = Y_TOP - (y / H) * (Y_TOP - Y_BOT);
  return (2 * Math.atan(Math.exp(m)) - Math.PI / 2) * 180 / Math.PI;
};

const out = new Uint8Array(N);
const counts = [0, 0, 0, 0];
for (let y = 0; y < H; y++) {
  const lat = unprojLat(y + 0.5);
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const lon = ((x + 0.5) / W) * 360 - 180;
    if (!isLand(i)) {
      const depth = Math.min(15, Math.floor(Math.sqrt(seaDist[i]) * 2.2));
      out[i] = depth << 4;
      counts[0]++;
      continue;
    }
    let e = 0;
    for (const [pts, width, hgt] of ranges) {
      let d = Infinity;
      if (pts.length === 1) d = Math.hypot(lon - pts[0][0], lat - pts[0][1]);
      else for (let k = 0; k + 1 < pts.length; k++) d = Math.min(d, segDist(lon, lat, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]));
      if (d < width * 2) e = Math.max(e, hgt * Math.max(0, 1 - (d / (width * 2)) ** 1.5));
    }
    const n = fbm(x / 22, y / 22, 7);
    const n2 = fbm(x / 6, y / 6, 31);
    e = e * (0.75 + 0.5 * n2) + (n - 0.5) * 0.35 + Math.min(coastDist[i], 30) / 30 * 0.12;
    let type = e > 0.62 ? 3 : e > 0.34 ? 2 : 1;
    let biome = 0;
    const dn = fbm(x / 15, y / 15, 99) - 0.5;
    for (const [a, b, c, d] of deserts) {
      const m = 2.5 + dn * 6;
      if (lon > a - m && lon < c + m && lat > b - m && lat < d + m) biome = 1;
    }
    if (lat > 64 + dn * 6 || (lat < -50)) biome = 2;
    if (names[country[i]] === 'Greenland') biome = 2;
    const shade = Math.max(0, Math.min(15, Math.floor(((e + 0.2) * 12) + n2 * 4)));
    out[i] = type | (biome << 2) | (shade << 4);
    counts[type]++;
  }
}
console.log('tiles water/plains/highland/mountain', counts);

// ---------- nations: one spawn per sizeable country, at its most interior tile ----------
const borderDist = bfsDist(
  (i) => {
    if (!isLand(i)) return true;
    const x = i % W, y = (i / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) return true;
      if (country[yy * W + xx] !== country[i]) return true;
    }
    return false;
  },
  (j, i) => country[j] === country[i] && isLand(j),
);
const best = new Map();
const area = new Map();
for (let i = 0; i < N; i++) {
  const c = country[i];
  if (c < 0) continue;
  area.set(c, (area.get(c) || 0) + 1);
  const cur = best.get(c);
  if (!cur || borderDist[i] > cur.d) best.set(c, { i, d: borderDist[i] });
}
const SHORT = {
  'United States of America': 'United States', 'Dem. Rep. Congo': 'DR Congo', 'Central African Rep.': 'Central Africa',
  'Bosnia and Herz.': 'Bosnia', 'Dominican Rep.': 'Dominican Rep.', 'Solomon Is.': 'Solomon Islands', 'S. Sudan': 'South Sudan',
  'Eq. Guinea': 'Equatorial Guinea', 'W. Sahara': 'Western Sahara', 'Falkland Is.': 'Falklands', 'Fr. S. Antarctic Lands': 'Kerguelen',
  "Côte d'Ivoire": 'Ivory Coast', 'N. Cyprus': 'North Cyprus', 'Somaliland': 'Somaliland',
};
const nations = [];
for (const [c, b] of best) {
  const a = area.get(c);
  if (a < 30) continue;
  const name = SHORT[names[c]] || names[c];
  nations.push({ name, x: b.i % W, y: (b.i / W) | 0, area: a });
}
nations.sort((a, b) => b.area - a.area);
console.log('nations', nations.length, 'land tiles', N - counts[0]);

const pub = path.resolve('public');
fs.mkdirSync(pub, { recursive: true });
fs.writeFileSync(path.join(pub, 'map.bin'), out);
fs.writeFileSync(path.join(pub, 'map.json'), JSON.stringify({ w: W, h: H, latTop: LAT_TOP, latBottom: LAT_BOTTOM, nations }));

// ---------- optional preview PNG ----------
if (process.argv.includes('--preview')) {
  const rgb = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const v = out[i], t = v & 3, b = (v >> 2) & 3, s = v >> 4;
    let c;
    if (t === 0) c = [20 + 3 * (15 - s), 60 + 5 * (15 - s), 120 + 5 * (15 - s)];
    else if (b === 2) c = [220 + s * 2, 225 + s * 2, 230];
    else if (t === 3) c = [200, 195, 190];
    else if (t === 2) c = b === 1 ? [200, 170, 120] : [170, 160, 110];
    else c = b === 1 ? [225, 205, 150] : [110 + s * 3, 160 + s * 2, 90];
    rgb.set(c, i * 3);
  }
  for (const n of nations) for (let d = -1; d <= 1; d++) { rgb.set([255, 0, 0], ((n.y + d) * W + n.x) * 3); rgb.set([255, 0, 0], (n.y * W + n.x + d) * 3); }
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) { raw[y * (W * 3 + 1)] = 0; rgb.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3); }
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcT[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  const p = process.argv[process.argv.indexOf('--preview') + 1];
  fs.writeFileSync(p, png);
  console.log('preview written', p);
}
