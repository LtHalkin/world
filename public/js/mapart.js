// Painted map art. Turns the tile terrain (1 byte per tile) into:
//  - water: a 1x canvas of ocean colour by depth (drawn with smoothing)
//  - land:  a SCALE x canvas with smooth coastlines, beaches, hill shading and
//           a soft surf band (transparent over open water)
//  - landMask: SCALE x mask (1 = land) used to clip territories to the coast
//  - mini:  a small composite for the minimap
export const SCALE = 3;

const LAND = {
  // [plains, highland, mountain] per biome: temperate, desert, snow
  0: [[124, 168, 92], [150, 158, 104], [158, 148, 132]],
  1: [[226, 204, 150], [208, 178, 126], [182, 160, 136]],
  2: [[226, 232, 236], [214, 222, 228], [240, 244, 248]],
};
const SAND = [232, 214, 160];
const SHALLOW = [86, 168, 206], DEEP = [22, 66, 118], FOAM = [196, 232, 246];

function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function buildMapArt(map) {
  const { w, h, terrain } = map, n = w * h, S = SCALE, W = w * S, H = h * S;
  const land = new Float32Array(n), hgt = new Float32Array(n);
  const cr = new Float32Array(n), cg = new Float32Array(n), cb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = terrain[i], t = v & 3, b = (v >> 2) & 3, s = v >> 4;
    if (t) {
      land[i] = 1;
      const base = (LAND[b] || LAND[0])[t - 1];
      const k = 0.9 + s * 0.014;
      cr[i] = base[0] * k; cg[i] = base[1] * k; cb[i] = base[2] * k;
      hgt[i] = (t === 1 ? 0 : t === 2 ? 0.9 : 2.2) + s * 0.07;
    }
  }
  // hill shading: light from the north-west
  const shd = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!land[i]) continue;
    const a = hgt[Math.max(0, y - 1) * w + Math.max(0, x - 1)], c = hgt[Math.min(h - 1, y + 1) * w + Math.min(w - 1, x + 1)];
    shd[i] = Math.max(-1, Math.min(1, (a - c) * 0.45));
  }

  // ---- water (1x): depth gradient + faint graticule
  const wc = document.createElement('canvas');
  wc.width = w; wc.height = h;
  const wx = wc.getContext('2d'), wi = wx.createImageData(w, h);
  for (let i = 0; i < n; i++) {
    const d = land[i] ? 0 : (terrain[i] >> 4) / 15;
    const e = Math.pow(d, 0.7);
    wi.data[i * 4] = SHALLOW[0] + (DEEP[0] - SHALLOW[0]) * e;
    wi.data[i * 4 + 1] = SHALLOW[1] + (DEEP[1] - SHALLOW[1]) * e;
    wi.data[i * 4 + 2] = SHALLOW[2] + (DEEP[2] - SHALLOW[2]) * e;
    wi.data[i * 4 + 3] = 255;
  }
  wx.putImageData(wi, 0, 0);
  // graticule every 20 degrees, very faint
  wx.strokeStyle = 'rgba(255,255,255,0.06)';
  wx.lineWidth = 0.6;
  const latTop = map.latTop ?? 74, latBottom = map.latBottom ?? -56;
  for (let lon = -180; lon <= 180; lon += 20) { const x = ((lon + 180) / 360) * w; wx.beginPath(); wx.moveTo(x, 0); wx.lineTo(x, h); wx.stroke(); }
  for (let lat = -40; lat <= 60; lat += 20) {
    const y = ((latTop - lat) / (latTop - latBottom)) * h;
    wx.beginPath(); wx.moveTo(0, y); wx.lineTo(w, y); wx.stroke();
  }

  // ---- land (S x)
  const lc = document.createElement('canvas');
  lc.width = W; lc.height = H;
  const lx = lc.getContext('2d'), li = lx.createImageData(W, H), D = li.data;
  const mask = new Uint8Array(W * H);
  for (let Y = 0; Y < H; Y++) {
    const fy = (Y + 0.5) / S - 0.5, y0 = Math.max(0, Math.min(h - 1, Math.floor(fy))), y1 = Math.min(h - 1, y0 + 1), ty = Math.max(0, Math.min(1, fy - y0));
    for (let X = 0; X < W; X++) {
      const fx = (X + 0.5) / S - 0.5, x0 = Math.max(0, Math.min(w - 1, Math.floor(fx))), x1 = Math.min(w - 1, x0 + 1), tx = Math.max(0, Math.min(1, fx - x0));
      const a = y0 * w + x0, b = y0 * w + x1, c = y1 * w + x0, d = y1 * w + x1;
      const wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wcn = (1 - tx) * ty, wd = tx * ty;
      const m = land[a] * wa + land[b] * wb + land[c] * wcn + land[d] * wd;
      const p = Y * W + X, o = p * 4;
      if (m < 0.12) continue; // open water: transparent
      if (m < 0.47) {
        // surf: light band hugging the shore
        const k = (m - 0.12) / 0.35;
        D[o] = FOAM[0]; D[o + 1] = FOAM[1]; D[o + 2] = FOAM[2];
        D[o + 3] = Math.round(255 * (0.08 + 0.42 * k * k));
        continue;
      }
      if (m >= 0.5) mask[p] = 1;
      const la = land[a] * wa, lb = land[b] * wb, lcn = land[c] * wcn, ld = land[d] * wd, ls = la + lb + lcn + ld;
      let r = (cr[a] * la + cr[b] * lb + cr[c] * lcn + cr[d] * ld) / ls;
      let g = (cg[a] * la + cg[b] * lb + cg[c] * lcn + cg[d] * ld) / ls;
      let bl = (cb[a] * la + cb[b] * lb + cb[c] * lcn + cb[d] * ld) / ls;
      // beach near the coast
      if (m < 0.68) {
        const k = ((0.68 - m) / 0.21) * 0.55;
        r += (SAND[0] - r) * k; g += (SAND[1] - g) * k; bl += (SAND[2] - bl) * k;
      }
      const sh = (shd[a] * wa + shd[b] * wb + shd[c] * wcn + shd[d] * wd);
      const nz = 0.965 + hash(X, Y) * 0.07;
      const lit = (1 + sh * 0.32) * nz * (m < 0.54 ? 0.86 : 1); // thin darker coastline
      D[o] = Math.min(255, r * lit); D[o + 1] = Math.min(255, g * lit); D[o + 2] = Math.min(255, bl * lit);
      D[o + 3] = m < 0.53 ? Math.round(255 * Math.min(1, (m - 0.47) / 0.06)) : 255; // anti-aliased edge
    }
  }
  lx.putImageData(li, 0, 0);

  // half-size, high-quality copy of the land for zoomed-out views,
  const ls = document.createElement('canvas');
  ls.width = Math.round(W / 2); ls.height = Math.round(H / 2);
  const lsx = ls.getContext('2d');
  lsx.imageSmoothingQuality = 'high';
  lsx.drawImage(lc, 0, 0, ls.width, ls.height);
  // ...with the ocean already underneath, so a zoomed-out frame is one image draw
  lsx.globalCompositeOperation = 'destination-over';
  lsx.drawImage(wc, 0, 0, ls.width, ls.height);
  lsx.globalCompositeOperation = 'source-over';

  // ---- minimap composite
  const mini = document.createElement('canvas');
  mini.width = w; mini.height = h;
  const mx = mini.getContext('2d');
  mx.drawImage(wc, 0, 0);
  mx.imageSmoothingQuality = 'high';
  mx.drawImage(lc, 0, 0, w, h);

  return { water: wc, land: lc, baseSmall: ls, landMask: mask, mini, scale: S };
}

// tileable caustic-like shimmer for animated water
export function buildShimmer() {
  const N = 256, c = document.createElement('canvas');
  c.width = c.height = N;
  const x = c.getContext('2d');
  const img = x.createImageData(N, N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const u = (i / N) * Math.PI * 2, v = (j / N) * Math.PI * 2;
    let s = Math.sin(u * 3 + Math.sin(v * 2) * 1.5) + Math.sin(v * 4 + Math.sin(u * 3) * 1.2) + Math.sin((u + v) * 2 + Math.sin(u * 5 - v) * 0.8);
    s = Math.max(0, s - 1.6) / 1.4;
    const o = (j * N + i) * 4;
    img.data[o] = 255; img.data[o + 1] = 255; img.data[o + 2] = 255;
    img.data[o + 3] = Math.round(255 * s * s);
  }
  x.putImageData(img, 0, 0);
  return c;
}
