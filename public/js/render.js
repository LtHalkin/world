// Canvas renderer: terrain, territories, buildings, units, labels, effects.
import { drawBadge, drawGlyph } from './icons.js';
import { buildMapArt, buildShimmer } from './mapart.js';
import { TICK_MS, NUKES, SCATTER_RING, SAM_RELOAD, SILO_RELOAD, DEFENSE_RADIUS, BOAT_SPEED, BATTLESHIP, TRAIN_SPEED } from './engine/constants.js';

const BADGE_STEPS = [5, 6, 7.5, 9.5, 12, 15]; // badge sprite sizes (radius, CSS px)

function hsl(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}
const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const shade = (c, f) => c.map((v) => Math.max(0, Math.min(255, Math.round(v * f))));

// ---- nation palette
// Colours are built in OKLCH so every hue has the same perceived brightness
// (HSL makes yellows glare and blues go muddy). 20 hues x 3 tones, with the
// warm-red band kept free for the local player.
const ME_COLOR = [232, 58, 48];
function oklchToRgb(L, C, H) {
  for (let c = C; c >= 0; c -= 0.005) {
    const hr = (H * Math.PI) / 180, a = c * Math.cos(hr), b = c * Math.sin(hr);
    const l_ = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m_ = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s_ = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const lin = [
      4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
      -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
      -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
    ];
    if (lin.every((v) => v >= -0.001 && v <= 1.001)) {
      return lin.map((v) => {
        v = Math.max(0, Math.min(1, v));
        return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
      });
    }
  }
  return [128, 128, 128];
}
function rgbToOklab(c) {
  const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
const labDist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const TONES = [[0.68, 0.17], [0.8, 0.13], [0.55, 0.14]]; // vivid, light, deep
export const PALETTE = [];
for (const [L, C] of TONES) {
  for (let k = 0; k < 20; k++) {
    const H = (52 + k * 15.6 + (L > 0.75 ? 7.8 : 0)) % 360; // skip the 10..50 red band
    if (L < 0.6 && H > 55 && H < 125) continue; // deep yellow-greens turn muddy olive
    PALETTE.push(oklchToRgb(L, C, H));
  }
}
const PAL_LAB = PALETTE.map(rgbToOklab), ME_LAB = rgbToOklab(ME_COLOR);

// provisional colour by id (lobby list, before the map is known)
export function playerColor(id, isMe) {
  if (isMe) return ME_COLOR;
  return PALETTE[(id * 7) % PALETTE.length];
}

// Pick a palette colour for each nation that differs as much as possible from the
// nations around it (and from the local player's red), spreading use of the palette.
export function assignColors(game, me, colors = [], only = -1) {
  const P = game.players, w = game.w, pos = [];
  for (let i = 0; i < P.length; i++) {
    const p = P[i];
    if (!p) continue;
    if (p.spawnTile >= 0) pos[i] = [p.spawnTile % w, (p.spawnTile / w) | 0];
    else if (p.tiles > 0) pos[i] = [p.sumX / p.tiles, p.sumY / p.tiles];
  }
  const use = new Float32Array(PALETTE.length), lab = [], R = 90;
  const pick = (i) => {
    let best = 0, bestS = Infinity;
    for (let c = 0; c < PALETTE.length; c++) {
      const L = PAL_LAB[c];
      let s = use[c] * 0.35 + Math.exp(-labDist(L, ME_LAB) / 0.06) * 4;
      if (pos[i]) {
        for (let j = 1; j < P.length; j++) {
          if (j === i || !lab[j] || !pos[j]) continue;
          const d = Math.hypot(pos[i][0] - pos[j][0], pos[i][1] - pos[j][1]);
          if (d > R) continue;
          s += (1 - d / R) ** 2 * 3 * Math.exp(-labDist(L, lab[j]) / 0.07);
        }
      }
      s += ((c * 2654435761 + i * 40503) % 997) / 997 * 1e-3; // stable tie-break
      if (s < bestS) { bestS = s; best = c; }
    }
    return best;
  };
  for (let i = 1; i < P.length; i++) {
    if (!P[i]) continue;
    // a colour unlocked on the player's account is used as is, by everyone
    if (P[i].customColor) { colors[i] = P[i].customColor; lab[i] = rgbToOklab(colors[i]); continue; }
    if (i === me) { colors[i] = ME_COLOR; lab[i] = ME_LAB; continue; }
    if (only >= 0 && i !== only && colors[i]) { lab[i] = rgbToOklab(colors[i]); continue; }
  }
  for (let i = 1; i < P.length; i++) {
    if (!P[i] || i === me || P[i].customColor || (only >= 0 && i !== only && colors[i])) {
      if (P[i] && colors[i]) { const c = PALETTE.findIndex((q) => q === colors[i]); if (c >= 0) use[c]++; }
      continue;
    }
    const c = pick(i);
    colors[i] = PALETTE[c]; lab[i] = PAL_LAB[c]; use[c]++;
  }
  colors[0] = [0, 0, 0];
  return colors;
}

export function terrainColor(v) {
  const t = v & 3, b = (v >> 2) & 3, s = v >> 4;
  if (t === 0) {
    const d = s / 15;
    return [Math.round(58 - 30 * d), Math.round(134 - 62 * d), Math.round(186 - 58 * d)];
  }
  const n = (s - 7) * 2.2;
  if (b === 2) return t === 3 ? [236, 240, 244] : [222 + n * 0.6, 230 + n * 0.5, 232];
  if (t === 3) return [208 + n, 202 + n, 194 + n];
  if (b === 1) return t === 2 ? [205 + n, 176 + n, 122 + n] : [228 + n, 206 + n, 152 + n];
  if (t === 2) return [178 + n, 168 + n, 112 + n];
  return [118 + n, 168 + n, 86 + n];
}

export const fmt = (v) => {
  v = Math.floor(v);
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(a >= 1e10 ? 1 : 2) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
  if (a >= 1e3) return (v / 1e3).toFixed(a >= 1e5 ? 0 : a >= 1e4 ? 1 : 2) + 'K';
  return String(v);
};

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cam = { x: 500, y: 250, z: 1 };
    this.fx = [];
    this.labels = new Map();
    this.labelTick = -999;
    this.lastTickAt = performance.now();
    this.sprites = new Map();   // pre-drawn building badges
    this.lsprite = new Map();   // pre-drawn nation labels, per nation
    this.dprCap = 2;
    this.resize();
    // resizing clears the canvas, so it is done at the start of the next frame, right
    // before that frame is drawn: a cleared, undrawn canvas is never shown
    window.addEventListener('resize', () => { this.resizePending = true; });
    // sprites drawn before the web font arrived used a fallback font: redraw them
    document.fonts?.addEventListener?.('loadingdone', () => this.clearSprites());
    this.watch(canvas);
  }

  clearSprites() { this.sprites.clear(); this.lsprite.clear(); }

  // If the browser resets its graphics (GPU) process, canvases come back blank. Then
  // everything drawn once and reused (map art, territories, sprites, the terrain
  // layer) is rebuilt on the next frame instead of staying black.
  watch(canvas) {
    canvas.addEventListener('contextrestored', () => { this.graphicsDirty = true; });
    return canvas;
  }
  rebuildGraphics() {
    this.graphicsDirty = false;
    if (this.map) { this.art = buildMapArt(this.map); this.watchArt(); this.terrainCanvas = this.art.mini; }
    this.shimmerPat = null;
    this.terrainKey = null;
    this.clearSprites();
    if (this.terrCtx && this.terrImg) this.terrCtx.putImageData(this.terrImg, 0, 0); // territories are kept in memory too
  }
  watchArt() { for (const k of ['water', 'land', 'baseSmall', 'mini']) if (this.art[k]) this.watch(this.art[k]); }

  resize() {
    this.resizePending = false;
    this.dpr = Math.min(this.dprCap, window.devicePixelRatio || 1);
    this.clearSprites();
    this.vw = window.innerWidth; this.vh = window.innerHeight;
    this.canvas.width = Math.round(this.vw * this.dpr);
    this.canvas.height = Math.round(this.vh * this.dpr);
    this.canvas.style.width = this.vw + 'px';
    this.canvas.style.height = this.vh + 'px';
    if (this.map) this.clampCam();
  }

  setMap(map) {
    this.map = map;
    this.art = buildMapArt(map);
    this.watchArt();
    this.terrainCanvas = this.art.mini;
    this.shimmer = buildShimmer();
    this.shimmerPat = null;
    this.fitWorld();
  }

  setGame(game, me) {
    this.game = game;
    this.me = me;
    const { w, h, n } = game, S = (this.S = this.art.scale);
    const HW = (this.HW = w * S), HH = (this.HH = h * S);
    this.colors = assignColors(game, me);
    this.colorSpawn = game.players.map((p) => (p ? p.spawnTile : -1));
    this.fill = []; this.band = []; this.border = []; this.badgeFill = [];
    this.warSet = new Set(); this.warGlowAt = 0;
    this.clearSprites();
    for (let i = 0; i < this.colors.length; i++) this.packColor(i);
    if (!this.terrCanvas || this.terrCanvas.width !== HW) {
      const tc = this.watch(document.createElement('canvas'));
      tc.width = HW; tc.height = HH;
      this.terrCanvas = tc;
      this.terrCtx = tc.getContext('2d');
      this.terrImg = this.terrCtx.createImageData(HW, HH);
      this.buf = new Uint32Array(this.terrImg.data.buffer);
      this.hiOwner = new Uint16Array(HW * HH);
    }
    this.shown = Uint16Array.from(game.owner);   // owner as currently displayed
    this.glow = new Float32Array(n);
    this.stB = new Uint32Array(n); this.stC = new Uint32Array(n); this.stamp = 0;
    this.queue = [];                             // [tile, revealAt] staggered reveals
    this.qHead = 0;
    this.fading = new Map();                     // tile -> reveal time (glow fade)
    this.dirtyTiles = []; this.recolor = [];
    this.chunkCols = Math.ceil(w / 32);
    this.chunkDirty = new Uint8Array(this.chunkCols * Math.ceil(h / 32));
    this.dirtyChunks = [];
    for (let t = 0; t < n; t++) this.computeBlock(t);
    for (let t = 0; t < n; t++) this.colorBlock(t);
    this.terrCtx.putImageData(this.terrImg, 0, 0);
    game.changed.length = 0;
    this.camTarget = null;
    this.vel = null;
    this.fx = [];
    this.labels.clear();
    this.lsmooth = new Map();
    this.labelTick = -999;
    this.labelAt = 0;
    this.selected = null;
  }

  // ---------------------------------------------------------------- sprites
  // A building badge is ~15 vector operations (shadow, gradient, ring, glyph). Each one
  // is pre-drawn once per type, colour, ring and size step and then drawn as a bitmap.
  sprite(key, ext, paint) {
    let s = this.sprites.get(key);
    if (!s) {
      if (this.sprites.size > 1500) this.sprites.clear();
      const d = this.dpr, px = Math.ceil(2 * ext * d) + 2, c = document.createElement('canvas');
      c.width = c.height = px;
      // small sprites stay in ordinary memory instead of each taking a GPU surface
      const x = c.getContext('2d', { willReadFrequently: true });
      x.setTransform(d, 0, 0, d, px / 2, px / 2); // origin at the centre, in CSS pixels
      paint(x);
      s = { c, size: px / d };
      this.sprites.set(key, s);
    }
    return s;
  }
  drawBadgeAt(ctx, type, fill, ring, sx, sy, r) {
    const r0 = BADGE_STEPS.find((v) => v >= r - 0.01) || r;
    const ringCol = ring === 1 ? 'rgba(255,236,200,0.95)' : ring === 2 ? 'rgba(143,208,255,0.95)' : undefined;
    const s = this.sprite(`b|${type}|${fill}|${ring}|${r0}`, r0 * 1.25, (x) => drawBadge(x, type, 0, 0, r0, fill, ringCol));
    const S = (s.size * r) / r0;
    ctx.drawImage(s.c, sx - S / 2, sy - S / 2, S, S);
  }
  drawLevelPip(ctx, level, bx, by, br) {
    const b0 = Math.ceil(br);
    const s = this.sprite(`l|${level}|${b0}`, b0 + 1.5, (x) => {
      x.beginPath(); x.arc(0, 0, b0, 0, Math.PI * 2);
      x.fillStyle = '#f5a524'; x.fill();
      x.lineWidth = 1.2; x.strokeStyle = 'rgba(20,14,4,0.9)'; x.stroke();
      x.fillStyle = '#1b1203'; x.font = `800 ${Math.round(b0 * 1.25)}px Rubik, sans-serif`;
      x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText(String(level), 0, 0.5);
    });
    const S = (s.size * br) / b0;
    ctx.drawImage(s.c, bx - S / 2, by - S / 2, S, S);
  }
  // outlined text (strokeText is one of the slowest canvas calls), redrawn only when
  // the text, font or colour changes
  textSprite(slot, text, font, px, lw, stroke, fill) {
    const key = text + '|' + font + '|' + fill;
    if (slot.key === key) return slot;
    const d = this.dpr, m = this.measureCtx || (this.measureCtx = document.createElement('canvas').getContext('2d'));
    m.font = font;
    const w = Math.ceil((m.measureText(text).width + lw * 2 + 4) * d), h = Math.ceil((px * 1.3 + lw * 2 + 2) * d);
    // The canvas only grows (in steps), so a troop count that changes every tick is
    // redrawn in place instead of allocating a new canvas each time. It lives in
    // ordinary memory: hundreds of small GPU surfaces churning can upset the GPU.
    let c = slot.c;
    if (!c || c.width < w || c.height < h || c.width * c.height > 6 * w * h + 8192) {
      c = slot.c = document.createElement('canvas');
      c.width = Math.ceil(w / 32) * 32; c.height = Math.ceil(h / 8) * 8;
      slot.x = c.getContext('2d', { willReadFrequently: true });
    }
    const x = slot.x;
    x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, c.width, c.height);
    x.setTransform(d, 0, 0, d, 0, 0);
    x.font = font; x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
    x.lineWidth = lw; x.strokeStyle = stroke; x.strokeText(text, w / d / 2, h / d / 2);
    x.fillStyle = fill; x.fillText(text, w / d / 2, h / d / 2);
    slot.key = key; slot.pw = w; slot.ph = h; slot.w = w / d; slot.h = h / d;
    return slot;
  }

  // If drawing alone keeps using most of the frame budget, render fewer pixels
  // (2x -> 1.5x -> 1x device pixels). Text and icons stay sharp-ish; motion stays smooth.
  adaptResolution(work) {
    if (this.dpr <= 1 || document.hidden) return;
    const F = this.workTimes || (this.workTimes = []);
    F.push(work);
    if (F.length < 120) return;
    F.sort((a, b) => a - b);
    const med = F[60];
    F.length = 0;
    if (med > 11) { this.dprCap = Math.max(1, this.dpr - 0.5); this.resizePending = true; }
  }

  pack(c, a) { return ((a << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0; }

  // fill: translucent body; band: a lighter inner rim; border: a deep outline of the same hue
  packColor(i) {
    const c = this.colors[i] || [0, 0, 0], me = i === this.me;
    const mix = (t, k) => c.map((v, j) => Math.round(v + (t[j] - v) * k));
    const war = this.warSet && this.warSet.has(i);
    this.fill[i] = this.pack(c, me ? 200 : 188);
    this.band[i] = war ? this.pack(mix([255, 70, 55], 0.6), 240) : this.pack(mix([255, 255, 255], 0.18), me ? 232 : 224);
    this.border[i] = war ? this.pack([255, 150, 135], 255) : this.pack(me ? [255, 236, 200] : mix([18, 20, 34], 0.42), 255);
    this.badgeFill[i] = css(shade(c, 0.55));
  }

  // in multiplayer, other humans pick their spawn during the game: colour them
  // against their new neighbours when they land
  checkSpawnColors() {
    const g = this.game;
    if (g.tick > g.spawnTicks + 2) return;
    for (let i = 1; i < g.players.length; i++) {
      const p = g.players[i];
      if (!p || i === this.me || p.spawnTile === this.colorSpawn[i]) continue;
      this.colorSpawn[i] = p.spawnTile;
      this.colors[i] = null;
      assignColors(g, this.me, this.colors, i);
      this.packColor(i);
      const O = this.shown;
      for (let t = 0; t < O.length; t++) if (O[t] === i) this.recolor.push(t);
      this.labels.delete(i);
    }
  }

  // Territories are drawn at SCALE x resolution. Each tile's 3x3 block is derived from
  // its neighbours with the Scale3x pixel-art rule, which rounds off diagonal steps.
  computeBlock(t) {
    const g = this.game, w = g.w, h = g.h, O = this.shown, S = this.S, HW = this.HW, HO = this.hiOwner;
    const x = t % w, y = (t / w) | 0;
    const E = O[t];
    const up = y > 0, dn = y < h - 1, lf = x > 0, rt = x < w - 1;
    const A = up && lf ? O[t - w - 1] : E, B = up ? O[t - w] : E, C = up && rt ? O[t - w + 1] : E;
    const D = lf ? O[t - 1] : E, F = rt ? O[t + 1] : E;
    const G = dn && lf ? O[t + w - 1] : E, H = dn ? O[t + w] : E, I = dn && rt ? O[t + w + 1] : E;
    let e0 = E, e1 = E, e2 = E, e3 = E, e5 = E, e6 = E, e7 = E, e8 = E;
    if (B !== H && D !== F) {
      if (D === B) e0 = D;
      if ((D === B && E !== C) || (B === F && E !== A)) e1 = B;
      if (B === F) e2 = F;
      if ((D === B && E !== G) || (D === H && E !== A)) e3 = D;
      if ((B === F && E !== I) || (H === F && E !== C)) e5 = F;
      if (D === H) e6 = D;
      if ((D === H && E !== I) || (H === F && E !== G)) e7 = H;
      if (H === F) e8 = F;
    }
    const p = y * S * HW + x * S;
    HO[p] = e0; HO[p + 1] = e1; HO[p + 2] = e2;
    HO[p + HW] = e3; HO[p + HW + 1] = E; HO[p + HW + 2] = e5;
    HO[p + 2 * HW] = e6; HO[p + 2 * HW + 1] = e7; HO[p + 2 * HW + 2] = e8;
  }

  // colour a tile's block: crisp outline, a brighter inner band, translucent fill
  colorBlock(t) {
    const g = this.game, w = g.w, S = this.S, HW = this.HW, HH = this.HH, HO = this.hiOwner, L = this.art.landMask, buf = this.buf;
    const x = t % w, y = (t / w) | 0, gl = this.glow[t];
    const eff = (q) => (L[q] ? HO[q] : 0);
    for (let j = 0; j < S; j++) {
      const Y = y * S + j;
      for (let i = 0; i < S; i++) {
        const X = x * S + i, p = Y * HW + X;
        const o = L[p] ? HO[p] : 0;
        if (!o) { buf[p] = 0; continue; }
        let c;
        if ((X > 0 && eff(p - 1) !== o) || (X < HW - 1 && eff(p + 1) !== o) || (Y > 0 && eff(p - HW) !== o) || (Y < HH - 1 && eff(p + HW) !== o)) c = this.border[o];
        else if ((X > 1 && eff(p - 2) !== o) || (X < HW - 2 && eff(p + 2) !== o) || (Y > 1 && eff(p - 2 * HW) !== o) || (Y < HH - 2 && eff(p + 2 * HW) !== o)) c = this.band[o];
        else c = this.fill[o];
        if (gl > 0) {
          // freshly taken land glows, then settles to its normal colour
          const r = c & 255, gg = (c >>> 8) & 255, b = (c >>> 16) & 255, a = c >>> 24, k = gl * 0.5;
          c = (((Math.min(255, a + (255 - a) * gl * 0.8)) << 24) | ((b + (255 - b) * k) << 16) | ((gg + (255 - gg) * k) << 8) | (r + (255 - r) * k)) >>> 0;
        }
        buf[p] = c;
      }
    }
  }

  // territory pixels are uploaded in 32x32-tile chunks, only where something changed
  touch(t) {
    const w = this.game.w, x = t % w, y = (t / w) | 0;
    const c = (y >> 5) * this.chunkCols + (x >> 5);
    if (!this.chunkDirty[c]) { this.chunkDirty[c] = 1; this.dirtyChunks.push(c); }
  }

  reveal(t, now, glow) {
    this.shown[t] = this.game.owner[t];
    if (glow && this.shown[t]) { this.fading.set(t, now); this.glow[t] = 1; }
    else if (this.glow[t]) { this.fading.delete(t); this.glow[t] = 0; }
    this.dirtyTiles.push(t);
  }

  // rebuild the blocks around changed tiles, then recolour a 1-tile ring around them
  flushTerritory() {
    const g = this.game, w = g.w, h = g.h;
    const st = ++this.stamp, B = [], C = [];
    for (const t of this.dirtyTiles) {
      const x = t % w, y = (t / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const m = yy * w + xx;
        if (this.stB[m] !== st) { this.stB[m] = st; B.push(m); }
      }
    }
    for (const m of B) this.computeBlock(m);
    for (const m of B) {
      const x = m % w, y = (m / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (this.stC[q] !== st) { this.stC[q] = st; C.push(q); }
      }
    }
    for (const q of this.recolor) if (this.stC[q] !== st) { this.stC[q] = st; C.push(q); }
    for (const q of C) { this.colorBlock(q); this.touch(q); }
    this.dirtyTiles.length = 0;
    this.recolor.length = 0;
  }

  // Ownership changes from the last tick(s) are revealed one by one across the
  // following tick interval (in conquest order), so fronts advance smoothly
  // instead of jumping 10 times a second.
  syncTerritory(now) {
    const g = this.game, ch = g.changed;
    this.checkSpawnColors();
    if (ch.length) {
      const backlog = this.queue.length - this.qHead;
      if (ch.length + backlog > 12000) {
        // huge batch (catch-up, nukes, spawn): show immediately
        for (let i = this.qHead; i < this.queue.length; i++) this.reveal(this.queue[i][0], now, false);
        for (const t of ch) this.reveal(t, now, false);
        this.queue = []; this.qHead = 0;
      } else {
        const span = this.tickSpan || TICK_MS;
        const start = Math.max(now, backlog ? this.queue[this.queue.length - 1][1] : now);
        const n = ch.length;
        for (let i = 0; i < n; i++) this.queue.push([ch[i], start + (span * i) / n]);
      }
      ch.length = 0;
    }
    const Q = this.queue;
    while (this.qHead < Q.length && Q[this.qHead][1] <= now) this.reveal(Q[this.qHead++][0], now, true);
    if (this.qHead > 4096) { this.queue = Q.slice(this.qHead); this.qHead = 0; }
    for (const [t, t0] of this.fading) {
      const k = 1 - (now - t0) / 520;
      if (k <= 0) { this.fading.delete(t); this.glow[t] = 0; }
      else this.glow[t] = k * k;
      this.recolor.push(t);
    }
    if (this.dirtyTiles.length || this.recolor.length) this.flushTerritory();
    if (this.dirtyChunks.length) {
      const S = this.S, C = 32 * S;
      for (const c of this.dirtyChunks) {
        this.chunkDirty[c] = 0;
        const cx = (c % this.chunkCols) * C, cy = Math.floor(c / this.chunkCols) * C;
        this.terrCtx.putImageData(this.terrImg, 0, 0, cx, cy, Math.min(C, this.HW - cx), Math.min(C, this.HH - cy));
      }
      this.dirtyChunks.length = 0;
    }
  }

  // Nations at war with us: bright red outlines (in the palette) plus a soft,
  // pulsing halo along their edges, rebuilt from their border tiles twice a second.
  setWarSet(ids) {
    const next = new Set(ids), prev = this.warSet || new Set();
    if (next.size === prev.size && [...next].every((i) => prev.has(i))) return;
    this.warSet = next;
    const changed = [...next].filter((i) => !prev.has(i)).concat([...prev].filter((i) => !next.has(i)));
    for (const i of changed) this.packColor(i);
    const O = this.shown, ch = new Set(changed);
    for (let t = 0; t < O.length; t++) if (ch.has(O[t])) this.recolor.push(t);
    this.warGlowAt = 0;
  }
  drawWarGlow(ctx, ox, oy, z, now) {
    const g = this.game;
    if (now - this.warGlowAt > 500) {
      this.warGlowAt = now;
      if (!this.glowRaw) {
        this.glowRaw = document.createElement('canvas'); this.glowRaw.width = g.w; this.glowRaw.height = g.h;
        this.glowRawCtx = this.glowRaw.getContext('2d');
        this.glowImg = this.glowRawCtx.createImageData(g.w, g.h);
        this.glowBuf = new Uint32Array(this.glowImg.data.buffer);
        this.glowCanvas = document.createElement('canvas'); this.glowCanvas.width = g.w; this.glowCanvas.height = g.h;
        this.glowCtx = this.glowCanvas.getContext('2d');
      }
      const B = this.glowBuf, col = this.pack([255, 60, 40], 255);
      B.fill(0);
      for (const id of this.warSet) { const p = g.players[id]; if (p && p.alive) for (const t of p.border) B[t] = col; }
      this.glowRawCtx.putImageData(this.glowImg, 0, 0);
      const gc = this.glowCtx;
      gc.clearRect(0, 0, g.w, g.h);
      gc.filter = 'blur(1.6px)';
      gc.drawImage(this.glowRaw, 0, 0);
      gc.drawImage(this.glowRaw, 0, 0);
      gc.filter = 'none';
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.5 + 0.3 * Math.sin(now / 380);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.glowCanvas, ox, oy, g.w * z, g.h * z);
    ctx.restore();
  }

  // The terrain never changes, so it is composed into a screen-sized layer only when
  // the camera moves (or, close up, ~8 times a second for the water shimmer) and
  // copied 1:1 otherwise: one cheap blit instead of re-scaling two big images.
  drawTerrain(ctx, ox, oy, z, now) {
    const tc = this.terrainLayer || (this.terrainLayer = this.watch(document.createElement('canvas')));
    const pw = this.canvas.width, ph = this.canvas.height, key = `${ox}|${oy}|${z}|${pw}|${ph}`;
    if (!pw || !ph) return;
    if (key !== this.terrainKey || (z > 2.4 && now - this.terrainAt > 120)) {
      if (tc.width !== pw || tc.height !== ph) { tc.width = pw; tc.height = ph; }
      const c = tc.getContext('2d');
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      c.fillStyle = '#163f6b';
      c.fillRect(0, 0, this.vw, this.vh);
      this.paintTerrain(c, ox, oy, z, now);
      this.terrainKey = key; this.terrainAt = now;
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(tc, 0, 0);
    ctx.restore();
  }

  // painted terrain: ocean, animated shimmer, land
  paintTerrain(ctx, ox, oy, z, now) {
    const W = this.map.w * z, H = this.map.h * z;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    // zoomed out: a pre-filtered half-size copy of land and sea in one draw
    if (z < 1.6) { ctx.drawImage(this.art.baseSmall, ox, oy, W, H); return; }
    ctx.drawImage(this.art.water, ox, oy, W, H);
    if (z > 2.4) {
      if (!this.shimmerPat) this.shimmerPat = ctx.createPattern(this.shimmer, 'repeat');
      const pat = this.shimmerPat, k = (z * 22) / 256, t = now / 1000;
      ctx.save();
      ctx.beginPath(); ctx.rect(Math.max(0, ox), Math.max(0, oy), Math.min(this.vw, W), Math.min(this.vh, H)); ctx.clip();
      ctx.fillStyle = pat;
      ctx.globalAlpha = Math.min(0.1, (z - 2.4) * 0.05);
      pat.setTransform(new DOMMatrix([k, 0, 0, k, ox + t * 6 * z * 0.1, oy + t * 3 * z * 0.1]));
      ctx.fillRect(0, 0, this.vw, this.vh);
      ctx.restore();
    }
    ctx.drawImage(this.art.land, ox, oy, W, H);
  }


  // ---------------------------------------------------------------- smooth camera
  updateCamera(dt) {
    const s = dt / 1000;
    if (this.zoomGoal) {
      const zg = this.zoomGoal;
      const f = 1 - Math.exp(-s * 14);
      const nz = this.cam.z * Math.pow(zg.z / this.cam.z, f);
      this.zoomAt(zg.sx, zg.sy, nz / this.cam.z, true);
      if (Math.abs(Math.log(zg.z / this.cam.z)) < 0.002 || this.cam.z <= this.minZ || this.cam.z >= 40) this.zoomGoal = null;
    }
    if (this.vel) {
      this.pan(this.vel.x * s, this.vel.y * s);
      const decay = Math.exp(-s * 5);
      this.vel.x *= decay; this.vel.y *= decay;
      if (Math.hypot(this.vel.x, this.vel.y) < 8) this.vel = null;
    }
    if (this.camTarget) {
      const t = this.camTarget, f = 1 - Math.exp(-s * 6);
      this.cam.x += (t.x - this.cam.x) * f; this.cam.y += (t.y - this.cam.y) * f;
      if (t.z) this.cam.z *= Math.pow(t.z / this.cam.z, f);
      this.clampCam();
      if (Math.hypot(t.x - this.cam.x, t.y - this.cam.y) < 0.05 && (!t.z || Math.abs(t.z - this.cam.z) < 0.01)) this.camTarget = null;
    }
  }
  smoothZoom(sx, sy, factor) {
    const base = this.zoomGoal ? this.zoomGoal.z : this.cam.z;
    const z = Math.max(this.minZ, Math.min(40, base * factor));
    this.zoomGoal = { z, sx, sy };
    this.camTarget = null;
  }
  glideTo(x, y, z) { this.camTarget = { x, y, z }; this.vel = null; }
  stopCamera() { this.zoomGoal = null; this.camTarget = null; this.vel = null; }

  // ---------------------------------------------------------------- camera
  fitWorld() {
    const { w, h } = this.map;
    this.cam.z = Math.max(this.vw / w, this.vh / h) * 1.0;
    this.cam.x = w / 2; this.cam.y = h / 2;
    this.minZ = Math.min(this.vw / w, this.vh / h) * 0.9;
    this.clampCam();
  }
  clampCam() {
    const { w, h } = this.map;
    this.minZ = Math.min(this.vw / w, this.vh / h) * 0.9;
    this.cam.z = Math.max(this.minZ, Math.min(40, this.cam.z));
    const hw = this.vw / 2 / this.cam.z, hh = this.vh / 2 / this.cam.z;
    this.cam.x = hw * 2 >= w ? w / 2 : Math.max(hw, Math.min(w - hw, this.cam.x));
    this.cam.y = hh * 2 >= h ? h / 2 : Math.max(hh, Math.min(h - hh, this.cam.y));
  }
  toScreen(x, y) { return [(x - this.cam.x) * this.cam.z + this.vw / 2, (y - this.cam.y) * this.cam.z + this.vh / 2]; }
  toWorld(sx, sy) { return [(sx - this.vw / 2) / this.cam.z + this.cam.x, (sy - this.vh / 2) / this.cam.z + this.cam.y]; }
  tileAt(sx, sy) {
    const [x, y] = this.toWorld(sx, sy);
    const tx = Math.floor(x), ty = Math.floor(y);
    if (tx < 0 || ty < 0 || tx >= this.map.w || ty >= this.map.h) return -1;
    return ty * this.map.w + tx;
  }
  zoomAt(sx, sy, factor) {
    const [wx, wy] = this.toWorld(sx, sy);
    this.cam.z *= factor;
    this.clampCam();
    const [nx, ny] = this.toWorld(sx, sy);
    this.cam.x += wx - nx; this.cam.y += wy - ny;
    this.clampCam();
  }
  pan(dx, dy) { this.cam.x -= dx / this.cam.z; this.cam.y -= dy / this.cam.z; this.clampCam(); }
  focusTile(t, z) {
    const w = this.map.w;
    this.cam.x = (t % w) + 0.5; this.cam.y = Math.floor(t / w) + 0.5;
    if (z) this.cam.z = z;
    this.clampCam();
  }
  visible(x, y, m = 30) { return x > -m && y > -m && x < this.vw + m && y < this.vh + m; }

  // ---------------------------------------------------------------- labels
  updateLabels() {
    // Place each name at the point of its territory furthest from any border
    // (two-pass distance transform), sized to fit inside the territory.
    const g = this.game;
    // every 8 ticks, and at most every 0.7s so fast-forward doesn't multiply the cost
    const now = performance.now();
    if ((g.tick - this.labelTick < 8 || now - this.labelAt < 700) && this.labels.size) return;
    this.labelTick = g.tick; this.labelAt = now;
    const w = g.w, h = g.h, n = g.n, O = g.owner;
    const D = this.ldist || (this.ldist = new Uint16Array(n));
    for (let y = 0; y < h; y++) {
      for (let x = 0, i = y * w; x < w; x++, i++) {
        const o = O[i];
        if (!o) { D[i] = 0; continue; }
        let v = x > 0 && O[i - 1] === o ? D[i - 1] + 1 : 1;
        if (y > 0) { const u = O[i - w] === o ? D[i - w] + 1 : 1; if (u < v) v = u; }
        D[i] = v;
      }
    }
    const np = g.players.length;
    const bestD = new Int32Array(np), bestT = new Int32Array(np).fill(-1);
    for (let y = h - 1; y >= 0; y--) {
      for (let x = w - 1, i = y * w + x; x >= 0; x--, i--) {
        const o = O[i];
        if (!o) continue;
        let v = D[i];
        if (x < w - 1) { const r = O[i + 1] === o ? D[i + 1] + 1 : 1; if (r < v) v = r; }
        if (y < h - 1) { const d = O[i + w] === o ? D[i + w] + 1 : 1; if (d < v) v = d; }
        D[i] = v;
        if (v > bestD[o]) { bestD[o] = v; bestT[o] = i; }
      }
    }
    this.labels.clear();
    for (let id = 1; id < np; id++) {
      const p = g.players[id];
      if (!p.alive || bestT[id] < 0) continue;
      const t = bestT[id];
      this.labels.set(id, { x: (t % w) + 0.5, y: Math.floor(t / w) + 0.5, r: bestD[id] });
    }
  }

  // ---------------------------------------------------------------- frame
  draw(ui) {
    if (this.resizePending) this.resize();
    if (this.ctx.isContextLost?.()) return; // nothing can be drawn until the browser restores it
    if (this.graphicsDirty) this.rebuildGraphics();
    const ctx = this.ctx, g = this.game, now = performance.now();
    const frameDt = Math.min(100, now - (this.lastDraw || now));
    this.updateCamera(frameDt);
    this.lastDraw = now;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    if (!this.map) { ctx.fillStyle = '#163f6b'; ctx.fillRect(0, 0, this.vw, this.vh); return; }
    const z = this.cam.z;
    const [ox, oy] = this.toScreen(0, 0);
    this.drawTerrain(ctx, ox, oy, z, now);
    if (!g) return;
    this.syncTerritory(now);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.terrCanvas, ox, oy, g.w * z, g.h * z);
    if (this.warSet.size) this.drawWarGlow(ctx, ox, oy, z, now);
    ctx.imageSmoothingEnabled = true;

    for (const f of g.fx) this.fx.push({ ...f, t0: now });
    g.fx.length = 0;

    const alpha = Math.max(0, Math.min(1, this.alpha ?? 0));
    const w = g.w;

    // placement preview radii (under icons)
    if (ui && ui.hoverTile >= 0 && ui.mode) this.drawPlacement(ui);

    // railways (under everything else)
    this.drawRails();
    for (const u of g.units) if (u.type === 'train') this.drawTrain(u, alpha);

    // structures
    const r = Math.max(5, Math.min(15, z * 2.4));
    const cx = this.cam.x, cy = this.cam.y, hw = this.vw / 2, hh = this.vh / 2;
    for (const s of g.structs.values()) {
      const sx = ((s.tile % w) + 0.5 - cx) * z + hw, sy = (((s.tile / w) | 0) + 0.5 - cy) * z + hh;
      if (!this.visible(sx, sy)) continue;
      const ring = s.owner === this.me ? 1 : this.allies && this.allies.has(s.owner) ? 2 : 0;
      this.drawBadgeAt(ctx, s.type, this.badgeFill[s.owner], ring, sx, sy, r);
      if (s.cooldown > 0 && (s.type === 'silo' || s.type === 'sam')) {
        // amber while it still has shots in this window, red once they are spent
        const spent = !(s.type === 'sam' ? g.samShotsLeft(s) : g.siloShotsLeft(s));
        ctx.beginPath(); ctx.strokeStyle = spent ? 'rgba(255,80,60,0.9)' : 'rgba(255,196,80,0.9)'; ctx.lineWidth = 2;
        const full = s.type === 'sam' ? SAM_RELOAD : SILO_RELOAD;
        ctx.arc(sx, sy, r + 2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, s.cooldown / Math.max(1, full)));
        ctx.stroke();
      }
      if (s.level > 1 && r >= 6.5) this.drawLevelPip(ctx, s.level, sx + r * 0.78, sy - r * 0.78, Math.max(5, r * 0.5));
    }

    // units
    for (const u of g.units) if (u.type !== 'train') this.drawUnit(u, alpha, now);

    // labels
    this.updateLabels();
    // names glide to their new spot instead of jumping when territory changes
    const S = this.lsmooth || (this.lsmooth = new Map());
    const kf = 1 - Math.exp(-frameDt / 1000 * 3.2);
    for (const [id, L] of this.labels) {
      let m = S.get(id);
      if (!m || Math.abs(m.x - L.x) + Math.abs(m.y - L.y) > 80) { m = { x: L.x, y: L.y, r: L.r }; S.set(id, m); }
      else { m.x += (L.x - m.x) * kf; m.y += (L.y - m.y) * kf; m.r += (L.r - m.r) * kf; }
    }
    for (const id of S.keys()) if (!this.labels.has(id)) S.delete(id);
    const LS = this.lsprite, dpr = this.dpr, snap = (v) => Math.round(v * dpr) / dpr;
    for (const id of this.labels.keys()) {
      const L = S.get(id);
      const p = g.players[id];
      const rpx = L.r * z;
      const size = Math.min(44, rpx * 0.82, (rpx * 2.3) / (p.name.length * 0.56 + 0.6));
      if (size < 6) continue;
      const [sx, sy] = this.toScreen(L.x, L.y);
      if (!this.visible(sx, sy, 100)) continue;
      ctx.globalAlpha = Math.min(1, (size - 6) / 4);  // fade in as the nation grows
      const ally = this.allies && this.allies.has(id), mine = id === this.me;
      const label = ally ? '\u2726 ' + p.name : p.name;
      const ny = sy - size * 0.38, ty = sy + size * 0.52;
      // drawn from sprites (sizes stepped by half a pixel) placed on whole device
      // pixels: crisp, and the text is only re-rendered when it or its size changes
      const sq = Math.round(size * 2) / 2;
      let slot = LS.get(id);
      if (!slot) LS.set(id, (slot = { name: {}, troops: {} }));
      const N = this.textSprite(slot.name, label, `700 ${sq}px Rubik, system-ui, sans-serif`, sq, Math.max(2.2, sq * 0.2), 'rgba(8,14,26,0.62)', ally ? '#b4e1ff' : mine ? '#fff6e6' : '#ffffff');
      ctx.drawImage(N.c, 0, 0, N.pw, N.ph, snap(sx - N.w / 2), snap(ny - N.h / 2), N.w, N.h);
      if (p.image && sq >= 9) this.drawNationImage(ctx, p, sx, ny - N.h / 2 - 4, Math.min(72, Math.max(18, sq * 1.5)));
      const tq = Math.round(sq * 0.66 * 2) / 2;
      // troop counts can change every tick at 4x: refresh the text at most ~7 times a second
      if (slot.tt === undefined || now - slot.ttAt > 140) { slot.tt = fmt(p.troops); slot.ttAt = now; }
      const Tt = this.textSprite(slot.troops, slot.tt, `600 ${tq}px Rubik, system-ui, sans-serif`, tq, Math.max(2, tq * 0.22), 'rgba(8,14,26,0.55)', mine ? '#ffd27a' : 'rgba(240,244,250,0.92)');
      ctx.drawImage(Tt.c, 0, 0, Tt.pw, Tt.ph, snap(sx - Tt.w / 2), snap(ty - Tt.h / 2), Tt.w, Tt.h);
    }
    for (const id of LS.keys()) if (!this.labels.has(id)) LS.delete(id);
    ctx.globalAlpha = 1;

    this.drawFx(now);
    this.adaptResolution(performance.now() - now);
  }

  // position along a tile path at a fractional index
  pathPos(path, fi) {
    fi = Math.max(0, Math.min(path.length - 1, fi));
    const i0 = Math.floor(fi), i1 = Math.min(path.length - 1, i0 + 1), f = fi - i0, w = this.game.w;
    const a = path[i0], b = path[i1];
    const ax = a % w, ay = Math.floor(a / w), bx = b % w, by = Math.floor(b / w);
    return [ax + (bx - ax) * f + 0.5, ay + (by - ay) * f + 0.5];
  }

  drawRails() {
    const ctx = this.ctx, g = this.game, z = this.cam.z, w = g.w;
    if (!g.rails || !g.rails.size) return;
    const [wx0, wy0] = this.toWorld(-20, -20), [wx1, wy1] = this.toWorld(this.vw + 20, this.vh + 20);
    const lines = (mine) => {
      ctx.beginPath();
      for (const [pid, edges] of g.rails) {
        if ((pid === this.me) !== mine) continue;
        for (const e of edges) {
          if (!e._pts) {
            // smoothed polyline: average neighbouring tiles, keep every 2nd point
            const P = e.path, pts = [];
            for (let i = 0; i < P.length; i += 2) {
              let sx = 0, sy = 0, n = 0;
              for (let k = Math.max(0, i - 2); k <= Math.min(P.length - 1, i + 2); k++) { sx += P[k] % w; sy += Math.floor(P[k] / w); n++; }
              pts.push([sx / n + 0.5, sy / n + 0.5]);
            }
            const L = P[P.length - 1];
            pts[0] = [(P[0] % w) + 0.5, Math.floor(P[0] / w) + 0.5];
            pts.push([(L % w) + 0.5, Math.floor(L / w) + 0.5]);
            let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
            for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
            e._pts = pts; e._box = [x0, y0, x1, y1];
          }
          const b = e._box;
          if (b[2] < wx0 || b[0] > wx1 || b[3] < wy0 || b[1] > wy1) continue;
          e._pts.forEach(([x, y], i) => { const sx = (x - this.cam.x) * z + this.vw / 2, sy = (y - this.cam.y) * z + this.vh / 2; i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
        }
      }
    };
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const mine of [false, true]) {
      lines(mine);
      ctx.globalAlpha = mine ? 1 : 0.6;
      ctx.strokeStyle = 'rgba(38,30,24,0.85)';
      ctx.lineWidth = Math.max(1.4, z * 0.55);
      ctx.stroke();
      if (z > 2.2) {
        // sleepers
        ctx.setLineDash([Math.max(1, z * 0.16), Math.max(2, z * 0.42)]);
        ctx.strokeStyle = mine ? 'rgba(214,190,140,0.95)' : 'rgba(190,175,150,0.8)';
        ctx.lineWidth = Math.max(2, z * 1.05);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(60,48,40,0.95)';
        ctx.lineWidth = Math.max(1, z * 0.22);
        ctx.stroke();
      } else if (mine) {
        ctx.strokeStyle = 'rgba(255,214,140,0.55)';
        ctx.lineWidth = Math.max(0.6, z * 0.2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = 'butt';
  }

  drawTrain(u, alpha) {
    const ctx = this.ctx, z = this.cam.z;
    const fi = Math.min(u.path.length - 1, u.pi + TRAIN_SPEED * alpha);
    const [hx, hy] = this.toScreen(...this.pathPos(u.path, fi));
    if (!this.visible(hx, hy, 60)) return;
    const col = this.colors[u.owner];
    const len = Math.max(3.2, z * 0.95), wid = Math.max(2.2, z * 0.6), gap = 1.35;
    for (let k = u.cars; k >= 0; k--) {
      const f0 = fi - k * gap * Math.max(1, 3.2 / Math.max(1, z)) * 0.5;
      if (f0 < 0) continue;
      const [ax, ay] = this.toScreen(...this.pathPos(u.path, f0));
      const [bx, by] = this.toScreen(...this.pathPos(u.path, f0 + 0.6));
      const ang = Math.atan2(by - ay, bx - ax);
      ctx.save();
      ctx.translate(ax, ay); ctx.rotate(ang);
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(-len / 2, -wid / 2, len, wid, wid * 0.3) : ctx.rect(-len / 2, -wid / 2, len, wid);
      ctx.fillStyle = k === 0 ? css(shade(col, 0.7)) : k % 2 ? '#e9c46a' : css(shade(col, 1.15));
      ctx.fill();
      ctx.lineWidth = Math.max(0.8, z * 0.08); ctx.strokeStyle = 'rgba(15,20,30,0.9)'; ctx.stroke();
      if (k === 0 && z > 2) { ctx.fillStyle = '#ffe8a8'; ctx.fillRect(len * 0.3, -wid * 0.25, len * 0.15, wid * 0.5); }
      ctx.restore();
    }
  }

  // small overview map: terrain + territories + current view rectangle
  drawMinimap(mc) {
    if (!this.map) return;
    const W = mc.width, H = mc.height, c = mc.getContext('2d');
    c.imageSmoothingEnabled = true;
    c.fillStyle = '#163b5c'; c.fillRect(0, 0, W, H);
    c.drawImage(this.terrainCanvas, 0, 0, W, H);
    if (this.game && this.terrCanvas) c.drawImage(this.terrCanvas, 0, 0, W, H);
    const [x0, y0] = this.toWorld(0, 0), [x1, y1] = this.toWorld(this.vw, this.vh);
    const kx = W / this.map.w, ky = H / this.map.h;
    c.strokeStyle = '#ffd27a'; c.lineWidth = 1.5 * (W / 210);
    c.strokeRect(Math.max(0, x0 * kx), Math.max(0, y0 * ky), Math.min(W, (x1 - x0) * kx), Math.min(H, (y1 - y0) * ky));
  }

  unitPos(u, alpha) {
    const speed = u.type === 'boat' ? BOAT_SPEED : u.type === 'trade' ? 1.5 : 1;
    const fi = Math.min(u.path.length - 1, u.pi + (u.type === 'battleship' && u.pi >= u.path.length - 1 ? 0 : speed * alpha));
    const i0 = Math.floor(fi), i1 = Math.min(u.path.length - 1, i0 + 1), f = fi - i0;
    const w = this.game.w;
    const a = u.path[i0], b = u.path[i1];
    const ax = a % w, ay = Math.floor(a / w), bx = b % w, by = Math.floor(b / w);
    const ahead = u.path[Math.min(u.path.length - 1, i0 + 3)];
    return { x: ax + (bx - ax) * f + 0.5, y: ay + (by - ay) * f + 0.5, dir: Math.atan2(Math.floor(ahead / w) - ay, (ahead % w) - ax) };
  }

  drawUnit(u, alpha, now) {
    const ctx = this.ctx, g = this.game, w = g.w, z = this.cam.z;
    const col = this.colors[u.owner];
    if (u.type === 'missile') {
      const fx = u.from % w + 0.5, fy = Math.floor(u.from / w) + 0.5, tx = u.to % w + 0.5, ty = Math.floor(u.to / w) + 0.5;
      const f = Math.min(1, (u.t + alpha) / u.dur);
      const dist = Math.hypot(tx - fx, ty - fy);
      const arc = (k) => [fx + (tx - fx) * k, fy + (ty - fy) * k - Math.sin(Math.PI * k) * dist * 0.3];
      const [s0x, s0y] = this.toScreen(tx, ty);
      const R = NUKES[u.kind].radius * z;
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = 'rgba(255,70,50,0.9)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(s0x, s0y, R, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      for (let k = 0; k <= 24; k++) {
        const kk = (f * k) / 24;
        const [wx, wy] = arc(kk);
        const [sx, sy] = this.toScreen(wx, wy);
        k ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy);
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 2; ctx.stroke();
      const [hx, hy] = this.toScreen(...arc(f));
      const hc = u.kind === 'hydrogen' ? '255,79,216' : '255,176,46';
      const gl = ctx.createRadialGradient(hx, hy, 0, hx, hy, 14);
      gl.addColorStop(0, `rgba(${hc},0.7)`); gl.addColorStop(1, `rgba(${hc},0)`);
      ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(hx, hy, 14, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff8e8';
      ctx.beginPath(); ctx.arc(hx, hy, 3 + Math.sin(now / 60) * 0.8, 0, Math.PI * 2); ctx.fill();
      return;
    }
    const pos = this.unitPos(u, alpha);
    const [sx, sy] = this.toScreen(pos.x, pos.y);
    if (!this.visible(sx, sy)) return;
    const s = Math.max(5, Math.min(16, z * 2.2)) * (u.type === 'battleship' ? 1.35 : u.type === 'trade' ? 0.85 : 1);
    if (u.pi < u.path.length - 1 && z > 1.4) {
      // foam wake
      const sp = u.type === 'boat' ? BOAT_SPEED : u.type === 'trade' ? 1.5 : 1;
      const fi = u.pi + sp * alpha;
      for (let k = 1; k <= 6; k++) {
        const f0 = fi - k * 1.1;
        if (f0 < 0) break;
        const [wx, wy] = this.toScreen(...this.pathPos(u.path, f0));
        ctx.beginPath();
        ctx.arc(wx, wy, Math.max(1, s * (0.22 + k * 0.07)), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(235,248,255,${0.32 * (1 - k / 7)})`;
        ctx.fill();
      }
    }
    ctx.save();
    ctx.translate(sx, sy);
    if (u.type === 'battleship' && this.selected === u.id) {
      ctx.beginPath(); ctx.arc(0, 0, BATTLESHIP.range * z, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.setLineDash([4, 4]); ctx.stroke(); ctx.setLineDash([]);
    }
    const flip = Math.cos(pos.dir) < 0 ? -1 : 1;
    ctx.scale(flip, 1);
    ctx.beginPath();
    ctx.moveTo(-s, -s * 0.15); ctx.lineTo(s, -s * 0.15); ctx.lineTo(s * 0.65, s * 0.45); ctx.lineTo(-s * 0.7, s * 0.45); ctx.closePath();
    ctx.fillStyle = u.type === 'trade' ? '#e9c46a' : u.type === 'battleship' ? '#6f7c8a' : css(col);
    ctx.fill();
    ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(15,20,30,0.9)'; ctx.stroke();
    if (u.type === 'battleship') {
      ctx.fillStyle = '#4c5763';
      ctx.fillRect(-s * 0.45, -s * 0.55, s * 0.7, s * 0.42);
      ctx.fillStyle = css(col);
      ctx.fillRect(-s * 0.12, -s * 0.95, s * 0.5, s * 0.32);
      ctx.fillStyle = '#4c5763';
      ctx.fillRect(s * 0.2, -s * 0.4, s * 0.7, s * 0.1);
    } else if (u.type === 'trade') {
      ctx.fillStyle = css(col); ctx.fillRect(-s * 0.4, -s * 0.6, s * 0.8, s * 0.45);
    } else {
      ctx.fillStyle = '#fff'; ctx.fillRect(-s * 0.08, -s * 0.9, s * 0.14, s * 0.75);
      ctx.beginPath(); ctx.moveTo(s * 0.06, -s * 0.9); ctx.lineTo(s * 0.6, -s * 0.3); ctx.lineTo(s * 0.06, -s * 0.3); ctx.fill();
    }
    ctx.restore();
    if (u.type === 'boat' && z > 1.6) {
      ctx.font = `700 ${Math.max(9, s * 0.9)}px Rubik, sans-serif`;
      ctx.textAlign = 'center'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.fillStyle = '#fff';
      ctx.strokeText(fmt(u.troops), sx, sy - s * 1.4); ctx.fillText(fmt(u.troops), sx, sy - s * 1.4);
    }
    if (u.type === 'battleship' && u.hp < BATTLESHIP.hp) {
      ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(sx - s, sy + s * 0.7, s * 2, 3);
      ctx.fillStyle = '#5be36b'; ctx.fillRect(sx - s, sy + s * 0.7, (s * 2 * u.hp) / BATTLESHIP.hp, 3);
    }
  }

  drawPlacement(ui) {
    const ctx = this.ctx, g = this.game, w = g.w, z = this.cam.z;
    const t = ui.hoverTile;
    const [sx, sy] = this.toScreen((t % w) + 0.5, Math.floor(t / w) + 0.5);
    let R = 0, col = 'rgba(255,255,255,0.8)';
    const nukeMode = ui.mode === 'atom' || ui.mode === 'hydrogen' || ui.mode === 'scatter';
    const nk = NUKES[ui.mode === 'scatter' ? 'hydrogen' : ui.mode];
    if (nukeMode) { R = nk.radius; col = 'rgba(255,60,40,0.95)'; }
    else if (ui.mode === 'sam') R = g.samRadius({ level: 1 });
    else if (ui.mode === 'silo') { R = g.siloRange({ level: 1 }); col = 'rgba(255,140,110,0.85)'; }
    else if (ui.mode === 'defense') R = DEFENSE_RADIUS;
    if (nukeMode) {
      // show enemy air defence coverage
      for (const s of g.structs.values()) {
        if (s.type !== 'sam' || s.owner === this.me || (this.allies && this.allies.has(s.owner))) continue;
        const [ax, ay] = this.toScreen((s.tile % w) + 0.5, Math.floor(s.tile / w) + 0.5);
        ctx.beginPath(); ctx.arc(ax, ay, g.samRadius(s) * z, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(80,170,255,0.08)'; ctx.fill();
        ctx.strokeStyle = 'rgba(80,170,255,0.5)'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      // our launchers' reach
      ctx.setLineDash([6, 6]); ctx.lineWidth = 1.5;
      for (const s of g.players[this.me].s.silo) {
        const [ax, ay] = this.toScreen((s.tile % w) + 0.5, Math.floor(s.tile / w) + 0.5);
        ctx.beginPath(); ctx.arc(ax, ay, g.siloRange(s) * z, 0, Math.PI * 2);
        ctx.strokeStyle = g.siloInRange(s, t) ? 'rgba(255,150,110,0.7)' : 'rgba(255,150,110,0.3)'; ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(sx, sy, nk.inner * z, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,60,40,0.18)'; ctx.fill();
      if (ui.mode === 'scatter') {
        // the four Atom Bombs around the centre
        for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
          const ax = sx + dx * SCATTER_RING * z, ay = sy + dy * SCATTER_RING * z;
          ctx.beginPath(); ctx.arc(ax, ay, NUKES.atom.radius * z, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,60,40,0.12)'; ctx.fill();
          ctx.strokeStyle = 'rgba(255,90,60,0.85)'; ctx.lineWidth = 1.5; ctx.stroke();
        }
      }
    }
    if (ui.mode === 'factory' || ui.mode === 'city' || ui.mode === 'port') {
      // preview the rail links this building would get
      const me = g.players[this.me], L = g.landId, tx = t % w, ty = Math.floor(t / w);
      const reach = (lvl) => g.railReach({ level: lvl });
      const links = [];
      if (ui.mode === 'factory') {
        const lvl = ui.upgrade ? ui.upgrade.level + 1 : 1;
        R = reach(lvl);
        for (const s of [...me.s.factory, ...me.s.city, ...me.s.port]) {
          if (s.tile === t || L[s.tile] !== L[t]) continue;
          const dx = (s.tile % w) - tx, dy = Math.floor(s.tile / w) - ty;
          if (dx * dx + dy * dy <= R * R) links.push(s.tile);
        }
        col = 'rgba(255,214,140,0.9)';
      }
      for (const f of me.s.factory) {
        if (f.tile === t || L[f.tile] !== L[t]) continue;
        const rr = g.railReach(f), dx = (f.tile % w) - tx, dy = Math.floor(f.tile / w) - ty;
        if (dx * dx + dy * dy <= rr * rr && !links.includes(f.tile)) links.push(f.tile);
      }
      ctx.setLineDash([5, 5]); ctx.strokeStyle = 'rgba(255,214,140,0.85)'; ctx.lineWidth = 2;
      ctx.beginPath();
      for (const lt of links) { const [lx, ly] = this.toScreen((lt % w) + 0.5, Math.floor(lt / w) + 0.5); ctx.moveTo(sx, sy); ctx.lineTo(lx, ly); }
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (ui.upgrade && ui.mode === 'sam') R = g.samRadius({ level: ui.upgrade.level + 1 });
    if (ui.upgrade && ui.mode === 'silo') R = g.siloRange({ level: ui.upgrade.level + 1 });
    if (ui.upgrade && ui.mode === 'defense') R = g.defenseRadius({ level: ui.upgrade.level + 1 });
    if (R) {
      ctx.beginPath(); ctx.arc(sx, sy, R * z, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.07)'; ctx.fill();
      ctx.setLineDash([7, 5]); ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
    }
    if (ui.upgrade) {
      const r = Math.max(6, Math.min(15, z * 2.4));
      ctx.beginPath(); ctx.arc(sx, sy, r + 4, 0, Math.PI * 2);
      ctx.strokeStyle = ui.valid ? '#4cd07d' : '#eb4034'; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.font = '800 11px Rubik, sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)'; ctx.fillStyle = ui.valid ? '#8ff0b0' : '#ff8a70';
      const txt = 'UPGRADE \u2192 LV ' + (ui.upgrade.level + 1);
      ctx.strokeText(txt, sx, sy - r - 12); ctx.fillText(txt, sx, sy - r - 12);
    } else if (ui.mode !== 'atom' && ui.mode !== 'hydrogen') {
      const r = Math.max(6, Math.min(15, z * 2.4));
      ctx.globalAlpha = 0.75;
      drawBadge(ctx, ui.mode, sx, sy, r, ui.valid ? '#2e7d4f' : '#8a2a2a');
      ctx.globalAlpha = 1;
    }
  }

  // a player's custom picture, floating above their name
  drawNationImage(ctx, p, cx, bottom, size) {
    const C = this.imgCache || (this.imgCache = new Map());
    let im = C.get(p.id);
    if (!im || im.src !== p.image) { im = new Image(); im.src = p.image; C.set(p.id, im); }
    if (!im.complete || !im.naturalWidth) return;
    const x = Math.round(cx - size / 2), y = Math.round(bottom - size), r = size * 0.18;
    ctx.save();
    ctx.beginPath(); ctx.roundRect(x, y, size, size, r);
    ctx.fillStyle = 'rgba(8,14,26,0.55)'; ctx.fill();
    ctx.clip();
    ctx.drawImage(im, x, y, size, size);
    ctx.restore();
    ctx.beginPath(); ctx.roundRect(x, y, size, size, r);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = Math.max(1.5, size * 0.04); ctx.stroke();
  }

  drawFx(now) {
    const ctx = this.ctx, w = this.game.w, z = this.cam.z;
    this.fx = this.fx.filter((f) => {
      const age = (now - f.t0) / 1000;
      if (f.kind === 'nuke') {
        const dur = f.big ? 3 : 2.2;
        if (age > dur) return false;
        const [sx, sy] = this.toScreen(f.x + 0.5, f.y + 0.5);
        const k = age / dur;
        const R = f.r * z;
        if (age < 0.35 && this.visible(sx, sy, R + 200)) {
          // flash
          ctx.fillStyle = `rgba(255,246,220,${(f.big ? 0.42 : 0.24) * (1 - age / 0.35)})`;
          ctx.fillRect(0, 0, this.vw, this.vh);
        }
        // shockwave
        ctx.beginPath(); ctx.arc(sx, sy, R * (0.2 + k * 2.2), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255,255,255,${0.35 * (1 - k) * (1 - k)})`; ctx.lineWidth = Math.max(1.5, R * 0.06 * (1 - k)); ctx.stroke();
        ctx.beginPath(); ctx.arc(sx, sy, R * (0.3 + k * 0.9), 0, Math.PI * 2);
        const gr = ctx.createRadialGradient(sx, sy, 0, sx, sy, Math.max(1, R * (0.3 + k * 0.9)));
        gr.addColorStop(0, `rgba(255,255,220,${0.95 * (1 - k)})`);
        gr.addColorStop(0.4, `rgba(255,170,40,${0.8 * (1 - k)})`);
        gr.addColorStop(1, `rgba(200,40,20,0)`);
        ctx.fillStyle = gr; ctx.fill();
        ctx.beginPath(); ctx.arc(sx, sy, R * (0.5 + k * 1.2), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255,240,200,${0.7 * (1 - k)})`; ctx.lineWidth = 3; ctx.stroke();
        return true;
      }
      if (f.kind === 'antimatter') {
        if (age > 4) return false;
        // a white-out, then a violet shockwave racing across the whole world
        if (f.flash && age < 1.2) { ctx.fillStyle = `rgba(255,255,255,${0.95 * (1 - age / 1.2)})`; ctx.fillRect(0, 0, this.vw, this.vh); }
        const [sx, sy] = this.toScreen(f.x + 0.5, f.y + 0.5);
        const k = age / 4, R = Math.max(this.vw, this.vh) * 0.9 * k;
        ctx.beginPath(); ctx.arc(sx, sy, R, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(190,120,255,${0.9 * (1 - k)})`; ctx.lineWidth = 30 * (1 - k) + 4; ctx.stroke();
        ctx.fillStyle = `rgba(120,60,200,${0.25 * (1 - k)})`; ctx.fillRect(0, 0, this.vw, this.vh);
        return true;
      }
      if (f.kind === 'intercept') {
        if (age > 1) return false;
        const [sx, sy] = this.toScreen(f.x + 0.5, f.y + 0.5);
        ctx.beginPath(); ctx.arc(sx, sy, 4 + age * 26, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(140,210,255,${1 - age})`; ctx.lineWidth = 2.5; ctx.stroke();
        if (age < 0.4 && f.sam != null) {
          const [ax, ay] = this.toScreen((f.sam % w) + 0.5, Math.floor(f.sam / w) + 0.5);
          ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(sx, sy);
          ctx.strokeStyle = `rgba(140,210,255,${1 - age / 0.4})`; ctx.lineWidth = 2; ctx.stroke();
        }
        return true;
      }
      if (f.kind === 'shot') {
        if (age > 0.35) return false;
        const [ax, ay] = this.toScreen((f.from % w) + 0.5, Math.floor(f.from / w) + 0.5);
        const [bx, by] = this.toScreen((f.to % w) + 0.5, Math.floor(f.to / w) + 0.5);
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
        ctx.strokeStyle = `rgba(255,220,120,${1 - age / 0.35})`; ctx.lineWidth = 2; ctx.stroke();
        ctx.beginPath(); ctx.arc(bx, by, 3 + age * 20, 0, Math.PI * 2); ctx.fillStyle = `rgba(255,150,60,${1 - age / 0.35})`; ctx.fill();
        return true;
      }
      if (f.kind === 'reinforce') {
        if (age > 2 || f.owner !== this.me) return false;
        const L = this.labels.get(f.owner);
        if (!L) return age < 2;
        const [sx, sy] = this.toScreen(L.x, L.y);
        const a = 1 - age / 2;
        ctx.font = '800 18px Rubik, sans-serif'; ctx.textAlign = 'center';
        ctx.lineWidth = 4; ctx.strokeStyle = `rgba(0,0,0,${0.6 * a})`; ctx.fillStyle = `rgba(143,208,255,${a})`;
        ctx.strokeText('+' + fmt(f.amount) + ' troops', sx, sy - 30 - age * 30); ctx.fillText('+' + fmt(f.amount) + ' troops', sx, sy - 30 - age * 30);
        return true;
      }
      if (f.kind === 'upgrade') {
        if (age > 0.9) return false;
        const [sx, sy] = this.toScreen((f.tile % w) + 0.5, Math.floor(f.tile / w) + 0.5);
        const k = age / 0.9;
        ctx.beginPath(); ctx.arc(sx, sy, 8 + k * 34, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(245,165,36,${1 - k})`; ctx.lineWidth = 3 * (1 - k) + 1; ctx.stroke();
        if (f.owner === this.me) {
          ctx.font = '800 14px Rubik, sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 3;
          ctx.strokeStyle = `rgba(0,0,0,${0.7 * (1 - k)})`; ctx.fillStyle = `rgba(255,210,122,${1 - k})`;
          ctx.strokeText('LEVEL ' + f.level, sx, sy - 22 - k * 18); ctx.fillText('LEVEL ' + f.level, sx, sy - 22 - k * 18);
        }
        return true;
      }
      if (f.kind === 'goldGift') {
        if (age > 2.4 || (f.to !== this.me && f.from !== this.me)) return false;
        const L = this.labels.get(this.me);
        if (!L) return age < 2.4;
        const [sx, sy] = this.toScreen(L.x, L.y);
        const a = 1 - age / 2.4, txt = (f.to === this.me ? '+' : '\u2212') + fmt(f.amount) + ' gold';
        ctx.font = '800 18px Rubik, sans-serif'; ctx.textAlign = 'center';
        ctx.lineWidth = 4; ctx.strokeStyle = `rgba(0,0,0,${0.6 * a})`; ctx.fillStyle = f.to === this.me ? `rgba(255,214,90,${a})` : `rgba(255,138,112,${a})`;
        ctx.strokeText(txt, sx, sy + 34 + age * 20); ctx.fillText(txt, sx, sy + 34 + age * 20);
        return true;
      }
      if (f.kind === 'gold') {
        if (age > 1.6 || f.owner !== this.me) return false;
        const [sx, sy] = this.toScreen((f.tile % w) + 0.5, Math.floor(f.tile / w) + 0.5);
        ctx.font = '800 13px Rubik, sans-serif'; ctx.textAlign = 'center';
        ctx.fillStyle = `rgba(255,214,90,${1 - age / 1.6})`; ctx.strokeStyle = `rgba(0,0,0,${0.6 * (1 - age / 1.6)})`; ctx.lineWidth = 3;
        ctx.strokeText('+' + fmt(f.amount), sx, sy - age * 24); ctx.fillText('+' + fmt(f.amount), sx, sy - age * 24);
        return true;
      }
      return false;
    });
  }
}

export { css, shade, drawGlyph };
