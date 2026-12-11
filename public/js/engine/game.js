// Deterministic game simulation. Runs identically on every client (lockstep).
import {
  TERRAIN_COST, DIFFICULTY, BUILDINGS, UNITS_BUY, buildCost, CITY_TROOPS, FACTORY_GOLD, PORT_GOLD,
  DEFENSE_RADIUS, DEFENSE_MULT, SAM_RADIUS, SAM_RADIUS_LEVEL, SAM_RELOAD, SILO_RANGE, SILO_RANGE_LEVEL, SILO_RELOAD, STRUCT_SPACING, NUKES,
  BOAT_SPEED, MAX_BOATS, TRADE_INTERVAL, BATTLESHIP, SPAWN_RADIUS, MAX_LEVEL, ALLY_REQUEST_TICKS, GOLD_REQUEST_SHARE, GOLD_REQUEST_COOLDOWN, BETRAYAL_TICKS, BETRAYAL_LOSS, WAR_DELAY, WAR_CALL_COOLDOWN, PEACE_MAX, PEACE_COOLDOWN, REINFORCE_COST, REINFORCE_SHARE, SCATTER_RING, REINFORCE_COOLDOWN, REINFORCE_CAP, RAIL_RADIUS, RAIL_RADIUS_LEVEL, TRAIN_INTERVAL, TRAIN_SPEED, TRAIN_GOLD, TRAIN_GOLD_LEVEL, MAX_TRAINS, START_TROOPS, START_GOLD, WIN_SHARE, TICKS_PER_SEC,
} from './constants.js';
import { RNG, Heap } from './util.js';
import { SeaSearch } from './sea.js';
import { botThink, botAnswerAlliance, botAnswerGold, botAnswerCall, botAnswerPeace } from './ai.js';

// Sea-distance landmarks depend only on the terrain, so they are computed once per map
// and shared by every game on it (see Game.prepareMap).
const LANDMARKS = new WeakMap();
const MAX_TRADE_SHIPS = 90;
const TRADE_SEARCH_BUDGET = 2500;   // sea tiles explored per tick for new trade routes
const MAX_TRADE_JOBS = 32;          // trade routes waiting to be searched
const SEA_LANDMARKS = 10;
const FAR = 65535;

const STRUCT_TYPES = Object.keys(BUILDINGS);

export class Game {
  /**
   * map: { w, h, terrain: Uint8Array, nations: [{name,x,y}] }
   * cfg: { seed, humans: [{name}], nations: number, difficulty, duration (minutes), spawnSeconds }
   */
  constructor(map, cfg) {
    this.cfg = cfg;
    const w = (this.w = map.w), h = (this.h = map.h), n = (this.n = w * h);
    this.terrain = map.terrain;
    this.type = new Uint8Array(n);
    this.coastal = new Uint8Array(n);
    let land = 0;
    for (let i = 0; i < n; i++) { this.type[i] = map.terrain[i] & 3; if (this.type[i]) land++; }
    for (let i = 0; i < n; i++) {
      if (!this.type[i]) continue;
      const x = i % w, y = (i / w) | 0;
      if ((x > 0 && !this.type[i - 1]) || (x < w - 1 && !this.type[i + 1]) || (y > 0 && !this.type[i - w]) || (y < h - 1 && !this.type[i + w])) this.coastal[i] = 1;
    }
    this.landTotal = land;
    this.owner = new Uint16Array(n);
    this.borderIdx = new Int32Array(n).fill(-1);
    this.rng = new RNG(cfg.seed);
    this.tick = 0;
    this.spawnTicks = Math.round((cfg.spawnSeconds ?? 12) * TICKS_PER_SEC);
    this.maxTicks = this.spawnTicks + Math.round((cfg.duration || 30) * 60 * TICKS_PER_SEC);
    this.players = [null];
    this.attacks = [];
    this.units = [];
    this.structs = new Map();
    this.nextId = 1;
    this.changed = [];
    this.events = [];
    this.fx = [];
    this.winner = 0;
    this.over = false;
    // scratch buffers
    this.mark = new Uint32Array(n);
    this.stamp = 0;
    this.queue = new Int32Array(n);
    this.parent = new Int32Array(n);
    this.pathCache = new Map();
    this.tradeJobs = [];          // queued trade-route searches { key, a, b }
    this.tradeJob = null;         // the one being searched
    this.gScore = new Int32Array(n);
    this.heap = new Heap(4096);
    this.alliances = new Map();   // pairKey -> { a, b, since, goldAt: {} }
    this.atWar = new Map();       // pairKey -> { a, b, since, start, by, peaceAt } — lasts until peace
    this.peace = new Map();       // pairKey -> { since }: no fighting until someone declares war
    this.wars = new Map();        // pairKey -> tick the declared war starts (former allies)
    this.requests = [];           // pending { id, kind: 'ally'|'gold', from, to, tick }
    this.rails = new Map();       // player id -> railway edges [{ a, b, owner, path }]
    this.railAdj = new Map();     // player id -> Map(station tile -> [{ to, e }])
    this.railPaths = new Map();
    this.railDirty = new Set();   // players whose network must be rebuilt
    this.computeLandmasses();
    this.computeSeas();

    for (const hmn of cfg.humans || []) {
      const p = this.addPlayer(hmn.name, false, null);
      // account unlocks; a player without an account has none
      p.perks = new Set(Array.isArray(hmn.perks) ? hmn.perks.filter((k) => typeof k === 'string') : []);
      // cosmetics, only read by the renderer
      p.customColor = Array.isArray(hmn.color) && hmn.color.length === 3 && hmn.color.every((v) => Number.isInteger(v) && v >= 0 && v <= 255) ? hmn.color : null;
      p.image = typeof hmn.image === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(hmn.image) ? hmn.image : null;
    }
    const nationList = map.nations.slice(0, Math.max(0, Math.min(cfg.nations ?? 40, map.nations.length)));
    for (const nat of nationList) {
      const p = this.addPlayer(nat.name, true, cfg.difficulty || 'medium');
      this.spawnAt(p, nat.y * w + nat.x);
    }
  }

  // Precompute terrain-only tables (sea landmarks) ahead of time (the client does it in
  // a background worker), so the first long sea route of a game doesn't cause a hitch.
  static prepareMap(map) {
    const g = Object.create(Game.prototype);
    const n = map.w * map.h;
    g.w = map.w; g.h = map.h; g.n = n; g.terrain = map.terrain;
    g.type = new Uint8Array(n);
    for (let i = 0; i < n; i++) g.type[i] = map.terrain[i] & 3;
    g.queue = new Int32Array(n);
    g.computeSeas();
    return g.seaLandmarks();
  }
  // landmarks prepared off the main thread (prep-worker.js). They depend only on the
  // terrain, so they are identical to the ones a game would compute itself.
  static hasLandmarks(map) { return LANDMARKS.has(map.terrain); }
  static installLandmarks(map, L) { if (!LANDMARKS.has(map.terrain)) LANDMARKS.set(map.terrain, L); }

  // connected land regions (4-neighbour), used for railways
  computeLandmasses() {
    const w = this.w, h = this.h, n = this.n, T = this.type, L = (this.landId = new Int32Array(n)), Q = this.queue;
    let id = 0;
    for (let i = 0; i < n; i++) {
      if (!T[i] || L[i]) continue;
      id++;
      let qh = 0, qt = 0;
      L[i] = id; Q[qt++] = i;
      while (qh < qt) {
        const c = Q[qh++], x = c % w;
        if (x > 0 && T[c - 1] && !L[c - 1]) { L[c - 1] = id; Q[qt++] = c - 1; }
        if (x < w - 1 && T[c + 1] && !L[c + 1]) { L[c + 1] = id; Q[qt++] = c + 1; }
        if (c >= w && T[c - w] && !L[c - w]) { L[c - w] = id; Q[qt++] = c - w; }
        if (c + w < n && T[c + w] && !L[c + w]) { L[c + w] = id; Q[qt++] = c + w; }
      }
    }
  }

  // connected bodies of water. Ships may cut a corner only where one of the two side
  // tiles is water, so 8-direction sailing connects exactly the 4-connected regions.
  computeSeas() {
    const w = this.w, n = this.n, T = this.type, S = (this.seaId = new Int32Array(n)), Q = this.queue;
    let id = 0, best = 0;
    this.mainSea = 0; this.mainSeaStart = -1;
    for (let i = 0; i < n; i++) {
      if (T[i] || S[i]) continue;
      id++;
      let qh = 0, qt = 0;
      S[i] = id; Q[qt++] = i;
      while (qh < qt) {
        const c = Q[qh++], x = c % w;
        if (x > 0 && !T[c - 1] && !S[c - 1]) { S[c - 1] = id; Q[qt++] = c - 1; }
        if (x < w - 1 && !T[c + 1] && !S[c + 1]) { S[c + 1] = id; Q[qt++] = c + 1; }
        if (c >= w && !T[c - w] && !S[c - w]) { S[c - w] = id; Q[qt++] = c - w; }
        if (c + w < n && !T[c + w] && !S[c + w]) { S[c + w] = id; Q[qt++] = c + w; }
      }
      if (qt > best) { best = qt; this.mainSea = id; this.mainSeaStart = i; }
    }
    this.portSeas = new Map(); // coastal tile -> sea ids it touches (terrain never changes)
  }
  seasOf(tile) {
    let s = this.portSeas.get(tile);
    if (!s) { s = [...new Set(this.waterNeighbors(tile).map((t) => this.seaId[t]))]; this.portSeas.set(tile, s); }
    return s;
  }
  shareSea(a, b) { const A = this.seasOf(a), B = this.seasOf(b); return A.some((x) => B.includes(x)); }

  // ------------------------------------------------------------------ players
  addPlayer(name, isBot, diff) {
    const id = this.players.length;
    const p = {
      id, name: String(name).slice(0, 24), isBot, diff, human: !isBot,
      troops: START_TROOPS, gold: START_GOLD, tiles: 0, border: [], alive: true, spawned: false,
      sumX: 0, sumY: 0, spawnTile: -1, boats: 0, lastAttacker: 0, thinkOffset: id % 10,
      s: { city: [], factory: [], port: [], defense: [], sam: [], silo: [] }, battleships: 0,
      lv: { city: 0, factory: 0, port: 0, defense: 0, sam: 0, silo: 0 }, betray: null, lastAttackTick: -9999, calledAt: -9999,
      troopRate: 0, goldRate: 0, elimTick: 0, killedBy: 0, reinforceAt: 0,
    };
    this.players.push(p);
    return p;
  }

  maxTroops(p) {
    return 20000 + p.tiles * 18 + Math.sqrt(p.tiles) * 1200 + p.lv.city * CITY_TROOPS;
  }
  goldPerTick(p) {
    return 5 + p.tiles * 0.12 + Math.sqrt(p.tiles) * 2 + p.lv.factory * FACTORY_GOLD + p.lv.port * PORT_GOLD;
  }
  growthMult(p) { return p.isBot ? DIFFICULTY[p.diff]?.growth ?? 1 : 1; }
  // bots have no accounts but keep using reinforcements
  hasPerk(p, k) { return p.isBot ? k === 'reinforce' : !!(p.perks && p.perks.has(k)); }

  isLand(t) { return this.type[t] !== 0; }

  spawnAt(p, center) {
    const w = this.w, cx = center % w, cy = (center / w) | 0, r = SPAWN_RADIUS;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r + 1) continue;
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= w || y >= this.h) continue;
      const t = y * w + x;
      if (this.type[t] && this.owner[t] === 0) this.conquer(t, p.id);
    }
    if (p.tiles > 0) { p.spawned = true; p.spawnTile = center; }
  }

  // ------------------------------------------------------------------ territory
  conquer(t, id) {
    const old = this.owner[t];
    if (old === id) return;
    const w = this.w, x = t % w, y = (t / w) | 0;
    if (old) {
      const o = this.players[old];
      o.tiles--; o.sumX -= x; o.sumY -= y;
      this.removeBorder(t, o);
    }
    this.owner[t] = id;
    if (id) { const p = this.players[id]; p.tiles++; p.sumX += x; p.sumY += y; }
    this.updateBorder(t);
    if (x > 0) this.updateBorder(t - 1);
    if (x < w - 1) this.updateBorder(t + 1);
    if (y > 0) this.updateBorder(t - w);
    if (y < this.h - 1) this.updateBorder(t + w);
    this.changed.push(t);
    const s = this.structs.get(t);
    if (s) {
      if (id) this.transferStruct(s, id);
      else this.destroyStruct(s);
    }
    if (old && this.players[old].tiles === 0) this.eliminate(this.players[old], id);
  }

  removeBorder(t, p) {
    const idx = this.borderIdx[t];
    if (idx < 0) return;
    const last = p.border.pop();
    if (last !== t) { p.border[idx] = last; this.borderIdx[last] = idx; }
    this.borderIdx[t] = -1;
  }

  updateBorder(t) {
    const o = this.owner[t];
    if (!o) return;
    const w = this.w, x = t % w, y = (t / w) | 0, O = this.owner;
    const isB = x === 0 || x === w - 1 || y === 0 || y === this.h - 1 || O[t - 1] !== o || O[t + 1] !== o || O[t - w] !== o || O[t + w] !== o;
    const idx = this.borderIdx[t];
    if (isB && idx < 0) { const p = this.players[o]; this.borderIdx[t] = p.border.length; p.border.push(t); }
    else if (!isB && idx >= 0) this.removeBorder(t, this.players[o]);
  }

  adjacentTo(t, id) {
    const w = this.w, x = t % w, y = (t / w) | 0, O = this.owner;
    return (x > 0 && O[t - 1] === id) || (x < w - 1 && O[t + 1] === id) || (y > 0 && O[t - w] === id) || (y < this.h - 1 && O[t + w] === id);
  }

  bordersPlayer(p, tid) {
    const w = this.w, h = this.h, O = this.owner, T = this.type;
    for (const t of p.border) {
      const x = t % w, y = (t / w) | 0;
      if (x > 0 && O[t - 1] === tid && T[t - 1]) return true;
      if (x < w - 1 && O[t + 1] === tid && T[t + 1]) return true;
      if (y > 0 && O[t - w] === tid && T[t - w]) return true;
      if (y < h - 1 && O[t + w] === tid && T[t + w]) return true;
    }
    return false;
  }

  eliminate(p, by) {
    if (!p.alive) return;
    p.alive = false;
    p.elimTick = this.tick;
    p.killedBy = by;
    p.troops = 0;
    for (const a of this.attacks) if (a.attacker === p.id) a.dead = true;
    this.units = this.units.filter((u) => u.owner !== p.id);
    for (const [k, al] of this.alliances) if (al.a === p.id || al.b === p.id) this.alliances.delete(k);
    for (const [k, w] of this.atWar) if (w.a === p.id || w.b === p.id) this.atWar.delete(k);
    for (const k of [...this.peace.keys()]) if (Math.floor(k / 65536) === p.id || k % 65536 === p.id) this.peace.delete(k);
    // total destruction: the nation that takes its last land seizes everything left
    const looter = by && by !== p.id ? this.players[by] : null;
    if (looter && looter.alive && p.gold > 0) {
      const gold = Math.floor(p.gold);
      looter.gold += gold;
      p.gold = 0;
      this.fx.push({ kind: 'goldGift', to: looter.id, from: p.id, amount: gold });
      this.event(`${looter.name} seized ${gold >= 1000 ? Math.round(gold / 1000) + 'K' : gold} gold from the ruins of ${p.name}`, 'loot', [by, p.id]);
    }
    this.requests = this.requests.filter((r) => r.from !== p.id && r.to !== p.id);
    this.railDirty.add(p.id);
    const killer = by ? this.players[by] : null;
    this.event(`${p.name} was eliminated${killer ? ' by ' + killer.name : ''}`, 'elim', [p.id, by]);
  }

  event(text, kind, pids = []) {
    this.events.push({ tick: this.tick, text, kind, pids });
    if (this.events.length > 200) this.events.splice(0, 100);
  }

  // ------------------------------------------------------------------ combat
  tileCost(t, tgt) {
    const tm = TERRAIN_COST[this.type[t]];
    if (!tgt) return 18 * tm;
    const density = tgt.troops / Math.max(1, tgt.tiles);
    const def = this.defended(t, tgt);
    return (30 + density * 1.25) * tm * def;
  }

  // defence multiplier on a tile: towers stack by level (radius and strength grow)
  defended(t, p) {
    const list = p.s.defense;
    if (!list.length) return 1;
    const w = this.w, x = t % w, y = (t / w) | 0;
    let best = 1;
    for (const s of list) {
      const r = this.defenseRadius(s);
      const dx = (s.tile % w) - x, dy = ((s.tile / w) | 0) - y;
      if (dx * dx + dy * dy <= r * r) { const m = DEFENSE_MULT + (s.level - 1) * 0.75; if (m > best) best = m; }
    }
    return best;
  }
  defenseRadius(s) { return DEFENSE_RADIUS + (s.level - 1) * 3; }
  samRadius(s) { return SAM_RADIUS + (s.level - 1) * SAM_RADIUS_LEVEL; }
  // a level-N site stops N missiles per window; the window starts at its first shot
  samShotsLeft(s) { return Math.max(0, s.level - (s.shots || 0)); }
  // launchers: a level-N site fires N missiles per window and reaches further each level
  siloRange(s) { return SILO_RANGE + (s.level - 1) * SILO_RANGE_LEVEL; }
  siloShotsLeft(s) { return Math.max(0, s.level - (s.shots || 0)); }
  siloInRange(s, tile) {
    const w = this.w, dx = (s.tile % w) - (tile % w), dy = ((s.tile / w) | 0) - ((tile / w) | 0), r = this.siloRange(s);
    return dx * dx + dy * dy <= r * r;
  }
  // the launcher that would fire at a tile: nearest one in range with a shot left.
  // Returns { silo } or { why: 'none' | 'range' | 'reload' }
  launcherFor(p, tile) {
    if (!p.s.silo.length) return { why: 'none' };
    const inRange = p.s.silo.filter((s) => this.siloInRange(s, tile));
    if (!inRange.length) return { why: 'range' };
    const silo = this.nearestOf(inRange, tile, (s) => this.siloShotsLeft(s) > 0);
    return silo ? { silo } : { why: 'reload' };
  }

  // ------------------------------------------------------------------ alliances
  pairKey(a, b) { return a < b ? a * 65536 + b : b * 65536 + a; }
  allied(a, b) { return a !== b && a > 0 && b > 0 && this.alliances.has(this.pairKey(a, b)); }
  alliesOf(id) {
    const out = [];
    for (const al of this.alliances.values()) { if (al.a === id) out.push(al.b); else if (al.b === id) out.push(al.a); }
    return out;
  }
  pendingRequest(kind, from, to) { return this.requests.find((r) => r.kind === kind && r.from === from && r.to === to); }

  formAlliance(a, b) {
    if (this.allied(a.id, b.id)) return;
    this.alliances.set(this.pairKey(a.id, b.id), { a: Math.min(a.id, b.id), b: Math.max(a.id, b.id), since: this.tick, goldAt: {} });
    this.requests = this.requests.filter((r) => !(r.kind === 'ally' && ((r.from === a.id && r.to === b.id) || (r.from === b.id && r.to === a.id))));
    // cancel fighting between the new allies
    for (const at of this.attacks) {
      if (at.dead) continue;
      if ((at.attacker === a.id && at.target === b.id) || (at.attacker === b.id && at.target === a.id)) {
        this.players[at.attacker].troops += at.troops; at.troops = 0; at.dead = true;
      }
    }
    if (a.betray && a.betray.target === b.id) a.betray = null;
    if (b.betray && b.betray.target === a.id) b.betray = null;
    this.wars.delete(this.pairKey(a.id, b.id));
    this.atWar.delete(this.pairKey(a.id, b.id));
    this.peace.delete(this.pairKey(a.id, b.id));
    this.event(`${a.name} and ${b.name} formed an alliance`, 'ally', [a.id, b.id]);
  }

  requestAlliance(p, tid) {
    const q = this.players[tid];
    if (!q || !q.alive || !p.alive || q === p || this.tick < this.spawnTicks) return;
    if (this.allied(p.id, tid) || this.pendingRequest('ally', p.id, tid)) return;
    if (this.pendingRequest('ally', tid, p.id)) return this.formAlliance(p, q); // they already asked us
    if (q.isBot) {
      if (botAnswerAlliance(this, q, p)) this.formAlliance(p, q);
      else this.event(`${q.name} declined an alliance with ${p.name}`, 'allyNo', [p.id, tid]);
      return;
    }
    this.requests.push({ id: this.nextId++, kind: 'ally', from: p.id, to: tid, tick: this.tick });
    this.event(`${p.name} wants to form an alliance with ${q.name}`, 'allyReq', [p.id, tid]);
  }

  breakAlliance(p, tid) {
    if (!this.allied(p.id, tid)) return;
    this.alliances.delete(this.pairKey(p.id, tid));
    p.betray = { target: tid, until: this.tick + BETRAYAL_TICKS };
    this.event(`${p.name} broke the alliance with ${this.players[tid].name}`, 'allyBreak', [p.id, tid]);
  }

  // ---- war and peace ------------------------------------------------------
  // A war lasts until the two sign a peace deal or one of them is destroyed.
  // Attacking (or nuking) a nation you aren't at war with starts one. Allies and
  // nations at peace can't be attacked until someone declares war: fighting then
  // starts WAR_DELAY ticks later, with no betrayal penalty.
  atWarWith(a, b) { return a !== b && a > 0 && b > 0 && this.atWar.has(this.pairKey(a, b)); }
  atPeace(a, b) { return a !== b && a > 0 && b > 0 && this.peace.has(this.pairKey(a, b)); }
  warEntry(a, b) { return this.atWar.get(this.pairKey(a, b)); }
  enemiesOf(id) {
    const out = [];
    for (const w of this.atWar.values()) { if (w.a === id) out.push(w.b); else if (w.b === id) out.push(w.a); }
    return out;
  }
  // may p send troops or missiles at tid right now?
  canFight(p, tid) { return !tid || !(this.allied(p, tid) || this.atPeace(p, tid) || this.warWait(p, tid)); }
  startWar(p, tid, start = this.tick, text = null) {
    const k = this.pairKey(p.id, tid);
    if (this.atWar.has(k)) return this.atWar.get(k);
    const q = this.players[tid];
    const w = { a: Math.min(p.id, tid), b: Math.max(p.id, tid), since: this.tick, start, by: p.id, peaceAt: {} };
    this.atWar.set(k, w);
    this.peace.delete(k);
    if (text !== false) this.event(text || `${p.name} went to war with ${q.name}`, 'war', [p.id, tid]);
    return w;
  }
  // the formal way: ends an alliance or a peace deal openly
  declareWar(p, tid) {
    const q = this.players[tid];
    if (!q || !q.alive || !p.alive || q === p || this.tick < this.spawnTicks) return false;
    const k = this.pairKey(p.id, tid);
    if (this.atWar.has(k)) return false;
    if (!this.alliances.has(k) && !this.peace.has(k)) { this.startWar(p, tid); return true; }
    this.alliances.delete(k);
    this.peace.delete(k);
    this.wars.set(k, this.tick + WAR_DELAY);
    if (p.betray && p.betray.target === tid) p.betray = null;
    this.requests = this.requests.filter((r) => !((r.from === p.id && r.to === tid) || (r.from === tid && r.to === p.id)));
    this.startWar(p, tid, this.tick + WAR_DELAY, `${p.name} declared war on ${q.name} — fighting starts in ${Math.round(WAR_DELAY / TICKS_PER_SEC)}s`);
    return true;
  }
  // terms: percentages; positive = the other side (tid) pays p, negative = p pays them
  proposePeace(p, tid, gold, troops) {
    const q = this.players[tid];
    const w = q && this.warEntry(p.id, tid);
    if (!w || !p.alive || !q.alive) return;
    gold = Math.max(-PEACE_MAX, Math.min(PEACE_MAX, Math.round(+gold || 0)));
    troops = Math.max(-PEACE_MAX, Math.min(PEACE_MAX, Math.round(+troops || 0)));
    if (this.tick - (w.peaceAt[p.id] ?? -1e9) < PEACE_COOLDOWN || this.pendingRequest('peace', p.id, tid)) return;
    w.peaceAt[p.id] = this.tick;
    if (q.isBot) {
      if (botAnswerPeace(this, q, p, gold, troops)) this.makePeace(p, q, gold, troops);
      else this.event(`${q.name} rejected ${p.name}'s peace terms`, 'peaceNo', [p.id, tid]);
      return;
    }
    this.requests.push({ id: this.nextId++, kind: 'peace', from: p.id, to: tid, gold, troops, tick: this.tick });
    this.event(`${p.name} offered ${q.name} peace`, 'peaceReq', [p.id, tid]);
  }
  makePeace(a, b, gold, troops) {
    const k = this.pairKey(a.id, b.id);
    if (!this.atWar.has(k)) return;
    this.atWar.delete(k);
    this.wars.delete(k);
    this.peace.set(k, { since: this.tick });
    for (const at of this.attacks) {
      if (at.dead) continue;
      if ((at.attacker === a.id && at.target === b.id) || (at.attacker === b.id && at.target === a.id)) {
        this.players[at.attacker].troops += at.troops; at.troops = 0; at.dead = true;
      }
    }
    const paid = [];
    const pay = (pct, key, label) => {
      if (!pct) return;
      const from = pct > 0 ? b : a, to = pct > 0 ? a : b;
      const amount = Math.floor(from[key] * Math.abs(pct) / 100);
      from[key] -= amount; to[key] += amount;
      paid.push(`${from.name} paid ${Math.abs(pct)}% of its ${label} (${amount >= 1000 ? Math.round(amount / 1000) + 'K' : amount})`);
      if (key === 'gold') this.fx.push({ kind: 'goldGift', to: to.id, from: from.id, amount });
    };
    pay(gold, 'gold', 'gold');
    pay(troops, 'troops', 'troops');
    this.event(`${a.name} and ${b.name} made peace${paid.length ? ' — ' + paid.join(', ') : ''}`, 'peace', [a.id, b.id]);
  }
  callAllies(p, tid) {
    const q = this.players[tid];
    if (!q || !q.alive || !p.alive || q === p || this.tick < this.spawnTicks) return;
    if (!this.canFight(p.id, tid) || this.tick - p.calledAt < WAR_CALL_COOLDOWN) return;
    const allies = this.alliesOf(p.id).filter((id) => this.players[id].alive && !this.allied(id, tid) && !this.atPeace(id, tid));
    if (!allies.length) return;
    p.calledAt = this.tick;
    this.startWar(p, tid);
    this.event(`${p.name} called ${allies.length === 1 ? this.players[allies[0]].name : allies.length + ' allies'} to war against ${q.name}`, 'warCall', [p.id, tid]);
    for (const id of allies) {
      const a = this.players[id];
      if (this.atWarWith(id, tid)) continue;
      if (a.isBot) {
        if (botAnswerCall(this, a, p, q)) this.joinWar(a, tid, p.id, (DIFFICULTY[a.diff] || DIFFICULTY.medium).ratio);
        else this.event(`${a.name} refused to join ${p.name}'s war against ${q.name}`, 'allyNo', [p.id, id]);
      } else if (!this.requests.some((r) => r.kind === 'war' && r.to === id && r.target === tid)) {
        this.requests.push({ id: this.nextId++, kind: 'war', from: p.id, to: id, target: tid, tick: this.tick });
      }
    }
  }
  joinWar(a, tid, leader, ratio = 0) {
    if (!a.alive || !this.players[tid].alive || !this.canFight(a.id, tid)) return;
    const L = this.players[leader], T = this.players[tid];
    this.startWar(a, tid, this.tick, false);
    this.event(`${a.name} joined ${L.name}'s war against ${T.name}`, 'warJoin', [a.id, leader, tid]);
    if (a.isBot) a.focus = { target: tid, until: this.tick + 900 };
    if (ratio > 0) this.assault(a, tid, ratio);
  }
  // attack a nation wherever we can reach it: over the border, else by boat
  assault(p, tid, ratio) {
    const q = this.players[tid];
    if (!q.alive || !q.border.length || !this.canFight(p.id, tid)) return;
    let tile = -1;
    if (this.bordersPlayer(p, tid)) {
      const w = this.w, B = p.border;
      for (let k = 0; k < B.length && tile < 0; k++) {
        const t = B[k], x = t % w;
        for (const j of [x > 0 ? t - 1 : -1, x < w - 1 ? t + 1 : -1, t - w, t + w]) if (j >= 0 && j < this.n && this.owner[j] === tid) { tile = j; break; }
      }
    } else tile = q.border[this.rng.int(q.border.length)];
    if (tile >= 0) this.launchAttack(p, tile, ratio);
  }
  // ticks until a declared war between a and b starts (0: they may fight)
  warWait(a, b) {
    const at = this.wars.get(this.pairKey(a, b));
    if (at === undefined) return 0;
    return at > this.tick ? at - this.tick : 0;
  }

  requestGold(p, tid) {
    const q = this.players[tid];
    if (!q || !q.alive || !this.allied(p.id, tid)) return;
    const al = this.alliances.get(this.pairKey(p.id, tid));
    if (this.tick - (al.goldAt[p.id] ?? -1e9) < GOLD_REQUEST_COOLDOWN) return;
    if (this.pendingRequest('gold', p.id, tid)) return;
    al.goldAt[p.id] = this.tick;
    if (q.isBot) {
      if (botAnswerGold(this, q, p)) this.giveGold(q, p);
      else this.event(`${q.name} refused to send gold to ${p.name}`, 'allyNo', [p.id, tid]);
      return;
    }
    this.requests.push({ id: this.nextId++, kind: 'gold', from: p.id, to: tid, tick: this.tick });
  }

  giveGold(from, to) {
    const amount = Math.floor(from.gold * GOLD_REQUEST_SHARE);
    from.gold -= amount; to.gold += amount;
    this.event(`${from.name} sent ${to.name} ${amount >= 1000 ? Math.round(amount / 1000) + 'K' : amount} gold`, 'gold', [to.id, from.id]);
    this.fx.push({ kind: 'goldGift', to: to.id, from: from.id, amount });
  }

  answerRequest(p, reqId, accept, ratio = 0) {
    const i = this.requests.findIndex((r) => r.id === reqId && r.to === p.id);
    if (i < 0) return;
    const r = this.requests[i];
    this.requests.splice(i, 1);
    const from = this.players[r.from];
    if (!from.alive) return;
    if (r.kind === 'ally') {
      if (accept) this.formAlliance(from, p);
      else this.event(`${p.name} declined an alliance with ${from.name}`, 'allyNo', [r.from, p.id]);
    } else if (r.kind === 'war') {
      if (accept && this.allied(p.id, r.from)) this.joinWar(p, r.target, r.from, ratio);
      else if (!accept) this.event(`${p.name} refused to join ${from.name}'s war against ${this.players[r.target].name}`, 'allyNo', [r.from, p.id]);
    } else if (r.kind === 'peace') {
      if (accept) this.makePeace(from, p, r.gold, r.troops);
      else this.event(`${p.name} rejected ${from.name}'s peace terms`, 'peaceNo', [r.from, p.id]);
    } else if (r.kind === 'gold') {
      if (accept && this.allied(p.id, r.from)) this.giveGold(p, from);
      else this.event(`${p.name} refused to send gold to ${from.name}`, 'allyNo', [r.from, p.id]);
    }
  }

  // Attacking someone you betrayed within the betrayal window costs half your army,
  // which defects to the victim. Returns false if the attack must not happen at all.
  checkHostility(p, tid) {
    if (!tid) return true;
    if (!this.canFight(p.id, tid)) return false;
    if (p.betray && p.betray.target === tid && this.tick <= p.betray.until) {
      const q = this.players[tid];
      const lost = Math.floor(p.troops * BETRAYAL_LOSS);
      p.troops -= lost; q.troops += lost;
      p.betray = null;
      this.event(`${p.name} betrayed ${q.name} — ${lost >= 1000 ? Math.round(lost / 1000) + 'K' : lost} troops deserted to ${q.name}`, 'betray', [p.id, tid]);
    }
    p.lastAttackTick = this.tick;
    if (!this.atWarWith(p.id, tid)) this.startWar(p, tid);
    return true;
  }

  launchAttack(p, tile, ratio) {
    if (!p.alive || !p.spawned || this.tick < this.spawnTicks) return;
    if (!(tile >= 0 && tile < this.n) || !this.type[tile]) return;
    const tid = this.owner[tile];
    if (tid === p.id) return;
    if (tid && !this.players[tid].alive) return;
    if (!this.canFight(p.id, tid)) return;
    ratio = Math.max(0.01, Math.min(1, +ratio || 0.25));
    if (Math.floor(p.troops * ratio) < 1) return;
    if (this.bordersPlayer(p, tid)) {
      this.checkHostility(p, tid);
      const troops = Math.floor(p.troops * ratio);
      p.troops -= troops;
      this.addAttack(p, tid, troops, tile);
    } else {
      const plan = this.planBoat(p, tile);
      if (!plan || !this.checkHostility(p, this.owner[plan.shore])) return;
      this.sendBoat(p, plan, Math.floor(p.troops * ratio));
    }
  }

  // Expansion is a wave: every frontier tile gets an arrival time (heap key) and each tick
  // the wave clock advances by a fixed amount, so fronts move at a steady speed. Tiles
  // with more friendly neighbours are cheaper (fills corners -> round, hole-free fronts),
  // and the border nearest the clicked tile starts first, so the push leans that way.
  addAttack(p, tid, troops, focus = -1) {
    // attacks in opposite directions cancel each other out first
    for (const a of this.attacks) {
      if (a.attacker === tid && a.target === p.id && !a.dead) {
        const m = Math.min(a.troops, troops);
        a.troops -= m; troops -= m;
        if (a.troops < 1) a.dead = true;
      }
    }
    if (tid) { const tp = this.players[tid]; tp.lastAttacker = p.id; }
    if (troops < 1) return;
    let a = this.attacks.find((x) => x.attacker === p.id && x.target === tid && !x.dead);
    if (a) { a.troops += troops; a.focus = focus; this.seedAttack(a, p); return; }
    a = { id: this.nextId++, attacker: p.id, target: tid, troops, heap: new Heap(256), dead: false, time: 0, focus };
    this.attacks.push(a);
    this.seedAttack(a, p);
  }

  // wave delay for entering tile j: terrain, minus a discount for each friendly neighbour
  // (sx, sy) is the step direction; steps heading toward the focus tile are faster
  stepCost(j, pid, sx, sy, focus) {
    const w = this.w, x = j % w, O = this.owner;
    const c = (x > 0 && O[j - 1] === pid ? 1 : 0) + (x < w - 1 && O[j + 1] === pid ? 1 : 0) + (j >= w && O[j - w] === pid ? 1 : 0) + (j + w < this.n && O[j + w] === pid ? 1 : 0);
    let k = TERRAIN_COST[this.type[j]] * (c >= 3 ? 0.25 : c === 2 ? 0.55 : 1);
    if (focus >= 0) {
      const dx = (focus % w) - x, dy = ((focus / w) | 0) - ((j / w) | 0), d = Math.sqrt(dx * dx + dy * dy);
      if (d > 2) k *= 1 - 0.32 * ((sx * dx + sy * dy) / d);
    }
    return k + this.rng.next() * 0.35;
  }

  seedAttack(a, p) {
    const w = this.w, h = this.h, O = this.owner, T = this.type, tid = a.target;
    const base = a.time, f = a.focus, fx = f % w, fy = (f / w) | 0;
    const push = (j) => {
      let k = base + this.rng.next() * 0.35;
      if (f >= 0) {
        const dx = (j % w) - fx, dy = ((j / w) | 0) - fy;
        k += Math.min(18, Math.sqrt(dx * dx + dy * dy) * 0.09);
      }
      a.heap.push(k, j);
    };
    for (const t of p.border) {
      const x = t % w, y = (t / w) | 0;
      if (x > 0 && O[t - 1] === tid && T[t - 1]) push(t - 1);
      if (x < w - 1 && O[t + 1] === tid && T[t + 1]) push(t + 1);
      if (y > 0 && O[t - w] === tid && T[t - w]) push(t - w);
      if (y < h - 1 && O[t + w] === tid && T[t + w]) push(t + w);
    }
  }

  stepAttack(a) {
    const p = this.players[a.attacker];
    const tgt = a.target ? this.players[a.target] : null;
    if (a.dead) return;
    if (!p.alive || (tgt && !tgt.alive)) {
      if (p.alive) p.troops += a.troops;
      a.dead = true;
      return;
    }
    const w = this.w, h = this.h, O = this.owner, T = this.type, tid = a.target, pid = p.id;
    const speed = tid ? 0.5 : 0.6;       // wave layers per tick
    a.time += speed;
    if (a.heap.size && a.heap.peekKey() > a.time) a.time = a.heap.peekKey(); // skip idle gaps
    let budget = 500;
    while (budget > 0 && a.heap.size > 0) {
      const pri = a.heap.peekKey();
      if (pri > a.time) break;
      const t = a.heap.pop();
      if (O[t] !== tid || !T[t] || !this.adjacentTo(t, p.id)) continue;
      const cost = this.tileCost(t, tgt);
      if (a.troops < cost) { a.troops = 0; break; }
      a.troops -= cost;
      if (tgt) {
        const loss = tgt.troops / Math.max(1, tgt.tiles);
        tgt.troops = Math.max(0, tgt.troops - loss);
      }
      this.conquer(t, p.id);
      budget--;
      const x = t % w, y = (t / w) | 0;
      const f = a.focus;
      if (x > 0 && O[t - 1] === tid && T[t - 1]) a.heap.push(pri + this.stepCost(t - 1, pid, -1, 0, f), t - 1);
      if (x < w - 1 && O[t + 1] === tid && T[t + 1]) a.heap.push(pri + this.stepCost(t + 1, pid, 1, 0, f), t + 1);
      if (y > 0 && O[t - w] === tid && T[t - w]) a.heap.push(pri + this.stepCost(t - w, pid, 0, -1, f), t - w);
      if (y < h - 1 && O[t + w] === tid && T[t + w]) a.heap.push(pri + this.stepCost(t + w, pid, 0, 1, f), t + w);
      if (tgt && !tgt.alive) break;
    }
    if (budget === 0 && a.heap.size) a.time = Math.min(a.time, a.heap.peekKey()); // huge front: don't build a backlog
    if (a.troops < 1 || a.heap.size === 0 || (tgt && !tgt.alive)) {
      p.troops += a.troops;
      a.troops = 0;
      a.dead = true;
    }
  }

  // ------------------------------------------------------------------ naval
  // Exact sailing distance (5 per straight step, 7 per diagonal) from one water tile to
  // every water tile of its sea. Dial's bucket queue: integer weights, no heap needed.
  seaDistances(src) {
    const w = this.w, h = this.h, T = this.type, D = new Uint16Array(this.n).fill(FAR);
    const B = [[src]];
    D[src] = 0;
    for (let d = 0; d < B.length; d++) {
      const list = B[d];
      if (!list) continue;
      B[d] = null;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (D[c] !== d) continue;
        const x = c % w, y = (c / w) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (T[j]) continue;
            const diag = dx && dy;
            if (diag && T[y * w + xx] && T[yy * w + x]) continue;
            const nd = d + (diag ? 7 : 5);
            if (nd < D[j]) { D[j] = nd; (B[nd] || (B[nd] = [])).push(j); }
          }
        }
      }
    }
    return D;
  }

  // Landmarks for the A* heuristic on the world ocean: far-apart sea points with exact
  // distance tables. |d(L, a) - d(L, b)| is a lower bound on the sailing distance a->b,
  // so routes are steered around continents instead of flooding whole oceans.
  seaLandmarks() {
    const key = this.terrain;
    let L = LANDMARKS.get(key);
    if (L) return L;
    L = [];
    if (this.mainSeaStart >= 0) {
      const n = this.n, S = this.seaId, main = this.mainSea;
      let far = this.mainSeaStart, D0 = this.seaDistances(far), fd = -1;
      for (let i = 0; i < n; i++) if (S[i] === main && D0[i] !== FAR && D0[i] > fd) { fd = D0[i]; far = i; }
      const minD = new Uint16Array(n).fill(FAR);
      for (let k = 0; k < SEA_LANDMARKS; k++) {
        const D = this.seaDistances(far);
        L.push(D);
        let next = -1, nd = -1;
        for (let i = 0; i < n; i++) {
          if (S[i] !== main) continue;
          if (D[i] < minD[i]) minD[i] = D[i];
          if (minD[i] > nd) { nd = minD[i]; next = i; }
        }
        if (next < 0 || nd <= 0) break;
        far = next;
      }
    }
    LANDMARKS.set(key, L);
    return L;
  }

  // A* sea route that finishes at once (battleships, invasions). See sea.js.
  seaPath(starts, isGoal, gx, gy, maxNodes = 200000) {
    const s = this.seaSync || (this.seaSync = new SeaSearch(this, true));
    s.begin(starts, isGoal, gx, gy, maxNodes).run(Infinity);
    return s.result;
  }

  waterNeighbors(t) {
    const w = this.w, h = this.h, x = t % w, y = (t / w) | 0, out = [];
    if (x > 0 && !this.type[t - 1]) out.push(t - 1);
    if (x < w - 1 && !this.type[t + 1]) out.push(t + 1);
    if (y > 0 && !this.type[t - w]) out.push(t - w);
    if (y < h - 1 && !this.type[t + w]) out.push(t + w);
    return out;
  }

  // nearest coastal land tile owned by the same owner as `tile`
  nearestShore(tile) {
    if (this.coastal[tile]) return tile;
    const w = this.w, h = this.h, O = this.owner, own = O[tile], M = this.mark, Q = this.queue;
    const st = ++this.stamp;
    let qh = 0, qt = 0;
    Q[qt++] = tile; M[tile] = st;
    while (qh < qt && qt < 30000) {
      const c = Q[qh++];
      if (this.coastal[c]) return c;
      const x = c % w, y = (c / w) | 0;
      const nb = [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, y > 0 ? c - w : -1, y < h - 1 ? c + w : -1];
      for (const j of nb) if (j >= 0 && M[j] !== st && this.type[j] && O[j] === own) { M[j] = st; Q[qt++] = j; }
    }
    return -1;
  }

  launchBoat(p, tile, troops) {
    const plan = this.planBoat(p, tile);
    if (!plan) return false;
    this.sendBoat(p, plan, troops);
    return true;
  }

  sendBoat(p, plan, troops) {
    if (troops < 1) return;
    p.troops -= troops;
    p.boats++;
    this.units.push({ id: this.nextId++, type: 'boat', owner: p.id, path: plan.path, pi: 0, troops, land: plan.shore, targetOwner: this.owner[plan.shore] });
  }

  planBoat(p, tile) {
    if (p.boats >= MAX_BOATS) return null;
    const shore = this.nearestShore(tile);
    if (shore < 0 || !this.canFight(p.id, this.owner[shore])) return null;
    const pid = p.id, O = this.owner, w = this.w, h = this.h;
    // our closest coast on the same water: none means no boat can get there, so stop
    // here instead of flooding a whole ocean; otherwise aim the search at it
    const seas = this.seasOf(shore), sx = shore % w, sy = (shore / w) | 0;
    let home = -1, hd = Infinity;
    for (const b of p.border) {
      if (!this.coastal[b]) continue;
      const dx = (b % w) - sx, dy = ((b / w) | 0) - sy, d = dx * dx + dy * dy;
      if (d < hd && this.seasOf(b).some((x) => seas.includes(x))) { hd = d; home = b; }
    }
    if (home < 0) return null;
    const aim = this.waterNeighbors(home).find((t) => seas.includes(this.seaId[t]));
    const goal = (c) => {
      const x = c % w, y = (c / w) | 0;
      return (x > 0 && O[c - 1] === pid) || (x < w - 1 && O[c + 1] === pid) || (y > 0 && O[c - w] === pid) || (y < h - 1 && O[c + w] === pid);
    };
    const path = this.seaPath(this.waterNeighbors(shore), goal, aim % w, (aim / w) | 0);
    return path ? { path: path.reverse(), shore } : null; // sail from our coast to theirs
  }

  landBoat(u) {
    const p = this.players[u.owner];
    p.boats = Math.max(0, p.boats - 1);
    if (!p.alive) return;
    const L = u.land, own = this.owner[L];
    if (own === p.id) { p.troops += u.troops; return; }
    const tgt = own ? this.players[own] : null;
    const cost = this.tileCost(L, tgt);
    if (u.troops < cost) { this.event(`${p.name}'s invasion was repelled`, 'boat', [p.id, own]); return; }
    if (tgt) tgt.troops = Math.max(0, tgt.troops - tgt.troops / Math.max(1, tgt.tiles));
    this.conquer(L, p.id);
    if (tgt && !tgt.alive) { p.troops += u.troops - cost; return; }
    this.addAttack(p, own, u.troops - cost, L);
  }

  // Trade routes depend only on the (fixed) terrain, so caching them never changes
  // results. Returns the route, null (no route) or undefined (not known yet: the request
  // is queued and the route is found a slice per tick by stepTradeJobs, so a long search
  // never causes a spike; the ship sets sail as soon as it is found).
  tradePath(a, b) {
    const key = a * 1000003 + b, cache = this.pathCache;
    let path = cache.get(key);
    if (path !== undefined) { cache.delete(key); cache.set(key, path); return path; } // keep recently used
    const back = cache.get(b * 1000003 + a);
    if (back !== undefined) path = back && back.slice().reverse(); // same route, sailed the other way
    else if (!this.shareSea(a, b)) path = null;
    else {
      const Q = this.tradeJobs;
      if (Q.length < MAX_TRADE_JOBS && !Q.some((j) => j.key === key)) Q.push({ key, a, b });
      return undefined;
    }
    this.cacheRoute(key, path);
    return path;
  }
  cacheRoute(key, path) {
    const cache = this.pathCache;
    if (cache.size >= 4000) cache.delete(cache.keys().next().value);
    cache.set(key, path);
  }
  // Work through queued trade-route searches with a fixed amount of work per tick
  // (counted in tiles, not time, so every client stays in step). Each found route is
  // cached and its ship sets sail.
  stepTradeJobs() {
    const Q = this.tradeJobs;
    let budget = TRADE_SEARCH_BUDGET;
    while (budget > 0 && (this.tradeJob || Q.length)) {
      const search = this.tradeSearch || (this.tradeSearch = new SeaSearch(this, false));
      if (!this.tradeJob) {
        const job = Q.shift(), from = this.structs.get(job.a), to = this.structs.get(job.b);
        if (!from || !to || from.type !== 'port' || to.type !== 'port') continue; // port gone
        const targets = this.waterNeighbors(job.b), w = this.w, gt = targets[0];
        search.begin(this.waterNeighbors(job.a), (c) => targets.includes(c), gt % w, (gt / w) | 0);
        this.tradeJob = job;
      }
      const done = search.run(budget);
      budget -= search.spent;
      if (!done) break;
      const job = this.tradeJob, found = search.result;
      this.tradeJob = null;
      const path = found && found.length > 1 ? Int32Array.from(found) : null;
      this.cacheRoute(job.key, path);
      if (path) this.sendTrade(job.a, job.b, path);
    }
  }
  // a trade ship from port a to port b (another nation's, or another of our own)
  sendTrade(a, b, path) {
    const from = this.structs.get(a), to = this.structs.get(b);
    if (!from || !to || from.type !== 'port' || to.type !== 'port' || a === b) return false;
    let count = 0;
    for (const u of this.units) if (u.type === 'trade') count++;
    if (count >= MAX_TRADE_SHIPS) return false;
    this.units.push({ id: this.nextId++, type: 'trade', owner: from.owner, dest: to.owner, destTile: b, path, pi: 0 });
    return true;
  }

  // ------------------------------------------------------------------ structures
  structCount(p, type) {
    if (type === 'battleship') return p.battleships;
    if (type === 'atom' || type === 'hydrogen' || type === 'scatter' || type === 'antimatter') return 0;
    return p.lv[type];
  }
  costFor(p, type) { return buildCost(type, this.structCount(p, type)); }

  canBuild(p, type, tile) {
    if (!BUILDINGS[type]) return 'Unknown building';
    if (!(tile >= 0 && tile < this.n) || this.owner[tile] !== p.id) return 'Must be your territory';
    if (p.gold < this.costFor(p, type)) return 'Not enough gold';
    if (type === 'port' && !this.coastal[tile]) return 'Ports must be on the coast';
    const w = this.w, x = tile % w, y = (tile / w) | 0, r = STRUCT_SPACING;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= this.h) continue;
      if (this.structs.has(yy * w + xx)) return 'Too close to another building';
    }
    return null;
  }

  build(p, type, tile) {
    if (!p.alive || !p.spawned || this.tick < this.spawnTicks) return false;
    if (type === 'battleship') return this.buildBattleship(p, tile);
    if (this.canBuild(p, type, tile)) return false;
    p.gold -= this.costFor(p, type);
    const s = { id: this.nextId++, type, owner: p.id, tile, cooldown: 0, timer: this.nextId % TRADE_INTERVAL, level: 1, shots: 0 };
    this.structs.set(tile, s);
    p.s[type].push(s);
    p.lv[type] += 1;
    if (type === 'city' || type === 'port' || type === 'factory') this.railDirty.add(p.id);
    return true;
  }

  canUpgrade(p, tile) {
    const s = this.structs.get(tile);
    if (!s || s.owner !== p.id) return 'Not your building';
    if (s.level >= MAX_LEVEL) return 'Already at max level';
    if (p.gold < this.costFor(p, s.type)) return 'Not enough gold';
    return null;
  }

  upgrade(p, tile) {
    if (!p.alive || this.tick < this.spawnTicks || this.canUpgrade(p, tile)) return false;
    const s = this.structs.get(tile);
    p.gold -= this.costFor(p, s.type);
    s.level++;
    p.lv[s.type] += 1;
    if (s.type === 'factory') this.railDirty.add(p.id);
    this.fx.push({ kind: 'upgrade', tile, owner: p.id, level: s.level });
    return true;
  }

  transferStruct(s, id) {
    const old = this.players[s.owner], np = this.players[id];
    const i = old.s[s.type].indexOf(s);
    if (i >= 0) old.s[s.type].splice(i, 1);
    old.lv[s.type] -= s.level;
    s.owner = id;
    np.s[s.type].push(s);
    np.lv[s.type] += s.level;
    this.railDirty.add(old.id); this.railDirty.add(id);
  }

  destroyStruct(s) {
    const old = this.players[s.owner];
    const i = old.s[s.type].indexOf(s);
    if (i >= 0) old.s[s.type].splice(i, 1);
    old.lv[s.type] -= s.level;
    this.structs.delete(s.tile);
    this.railDirty.add(old.id);
  }

  // ------------------------------------------------------------------ railways
  railReach(f) { return RAIL_RADIUS + (f.level - 1) * RAIL_RADIUS_LEVEL; }

  // shortest 8-direction path a -> b over the owner's land, inside a box around both ends
  railPath(a, b, pid) {
    const key = a < b ? a * this.n + b : b * this.n + a;
    const O = this.owner;
    const cached = this.railPaths.get(key);
    if (cached && cached.every((t) => O[t] === pid)) return cached;
    const w = this.w, h = this.h, M = this.mark, Q = this.queue, P = this.parent;
    const ax = a % w, ay = (a / w) | 0, bx = b % w, by = (b / w) | 0, m = 14;
    const x0 = Math.max(0, Math.min(ax, bx) - m), x1 = Math.min(w - 1, Math.max(ax, bx) + m);
    const y0 = Math.max(0, Math.min(ay, by) - m), y1 = Math.min(h - 1, Math.max(ay, by) + m);
    const st = ++this.stamp;
    let qh = 0, qt = 0, path = null;
    M[a] = st; P[a] = -1; Q[qt++] = a;
    while (qh < qt) {
      const c = Q[qh++];
      if (c === b) {
        path = [];
        for (let k = c; k !== -1; k = P[k]) path.push(k);
        path.reverse();
        break;
      }
      const x = c % w, y = (c / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < y0 || yy > y1) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx;
          if (xx < x0 || xx > x1) continue;
          const j = yy * w + xx;
          if (O[j] !== pid || M[j] === st) continue;
          if (dx && dy && O[y * w + xx] !== pid && O[yy * w + x] !== pid) continue;
          M[j] = st; P[j] = c; Q[qt++] = j;
        }
      }
    }
    if (path && a > b) path.reverse(); // stored from the lower tile to the higher one
    if (this.railPaths.size > 6000) this.railPaths.clear();
    if (path) this.railPaths.set(key, path); else this.railPaths.delete(key);
    return path;
  }

  rebuildRails() {
    const ids = [...this.railDirty].sort((x, y) => x - y);
    this.railDirty.clear();
    const w = this.w, L = this.landId;
    for (const pid of ids) {
      const p = this.players[pid];
      this.rails.delete(pid);
      this.railAdj.delete(pid);
      if (!p || !p.alive || !p.s.factory.length) continue;
      const edges = [], adj = new Map();
      const nodes = [...p.s.factory, ...p.s.city, ...p.s.port];
      const seen = new Set();
      for (const f of p.s.factory) {
        const R = this.railReach(f), fx = f.tile % w, fy = (f.tile / w) | 0;
        for (const s of nodes) {
          if (s === f || L[s.tile] !== L[f.tile]) continue;
          const dx = (s.tile % w) - fx, dy = ((s.tile / w) | 0) - fy;
          if (dx * dx + dy * dy > R * R) continue;
          const lo = Math.min(f.tile, s.tile), hi = Math.max(f.tile, s.tile), key = lo * this.n + hi;
          if (seen.has(key)) continue;
          seen.add(key);
          const path = this.railPath(lo, hi, pid);
          if (!path) continue;
          const e = { a: lo, b: hi, owner: pid, path };
          edges.push(e);
          if (!adj.has(lo)) adj.set(lo, []);
          if (!adj.has(hi)) adj.set(hi, []);
          adj.get(lo).push({ to: hi, e });
          adj.get(hi).push({ to: lo, e });
        }
      }
      if (edges.length) { this.rails.set(pid, edges); this.railAdj.set(pid, adj); }
    }
  }

  // stations reachable by rail from one of a player's structure tiles
  railNetwork(pid, tile) {
    const adj = this.railAdj.get(pid);
    const out = [], parent = new Map([[tile, null]]), q = [tile];
    if (!adj) return { stations: out, parent };
    for (let i = 0; i < q.length; i++) {
      for (const { to, e } of adj.get(q[i]) || []) {
        if (parent.has(to)) continue;
        parent.set(to, { from: q[i], e });
        q.push(to); out.push(to);
      }
    }
    return { stations: out, parent };
  }

  dispatchTrain(f, trainCount) {
    const p = this.players[f.owner];
    if ((trainCount.get(p.id) || 0) >= MAX_TRAINS) return;
    const { stations, parent } = this.railNetwork(p.id, f.tile);
    if (!stations.length) return;
    const dest = stations[this.rng.int(stations.length)];
    const legs = [];
    for (let t = dest; parent.get(t); t = parent.get(t).from) legs.push(parent.get(t));
    legs.reverse();
    const path = [f.tile];
    for (const { from, e } of legs) {
      const seg = e.a === from ? e.path : e.path.slice().reverse();
      for (let k = 1; k < seg.length; k++) path.push(seg[k]);
    }
    if (path.length < 2) return;
    const gold = TRAIN_GOLD + TRAIN_GOLD_LEVEL * (f.level - 1);
    this.units.push({ id: this.nextId++, type: 'train', owner: p.id, path, pi: 0, gold, destTile: dest, cars: Math.min(5, 2 + Math.floor(f.level / 3)) });
    trainCount.set(p.id, (trainCount.get(p.id) || 0) + 1);
  }

  nearestOf(list, tile, filter) {
    const w = this.w, x = tile % w, y = (tile / w) | 0;
    let best = null, bd = Infinity;
    for (const s of list) {
      if (filter && !filter(s)) continue;
      const dx = (s.tile % w) - x, dy = ((s.tile / w) | 0) - y, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  buildBattleship(p, tile) {
    if (!p.s.port.length) return false;
    if (!(tile >= 0 && tile < this.n)) return false;
    const cost = this.costFor(p, 'battleship');
    if (p.gold < cost) return false;
    const port = this.nearestOf(p.s.port, tile);
    const start = this.waterNeighbors(port.tile)[0];
    if (start === undefined) return false;
    p.gold -= cost;
    p.battleships++;
    const center = !this.type[tile] ? tile : start;
    this.units.push({ id: this.nextId++, type: 'battleship', owner: p.id, path: [start], pi: 0, hp: BATTLESHIP.hp, center, cooldown: 0, tile: start });
    return true;
  }

  launchNuke(p, kind, tile) {
    const scatter = kind === 'scatter';
    if ((!NUKES[kind] && !scatter) || !p.alive || this.tick < this.spawnTicks) return false;
    if (scatter && !this.hasPerk(p, 'scatter')) return false;
    if (!(tile >= 0 && tile < this.n)) return false;
    const cost = this.costFor(p, kind);
    if (p.gold < cost) return false;
    const silo = this.launcherFor(p, tile).silo;
    if (!silo) return false;
    if (!this.checkHostility(p, this.owner[tile])) return false;
    p.gold -= cost;
    if (!silo.shots) silo.cooldown = SILO_RELOAD;
    silo.shots = (silo.shots || 0) + 1;
    const w = this.w, h = this.h;
    if (scatter) {
      // a Hydrogen Bomb on the target and four Atom Bombs around it
      this.fireMissile(p, silo, 'hydrogen', tile, 0);
      const tx = tile % w, ty = (tile / w) | 0, R = SCATTER_RING;
      [[R, 0], [0, R], [-R, 0], [0, -R]].forEach(([dx, dy], k) => {
        const x = Math.max(0, Math.min(w - 1, tx + dx)), y = Math.max(0, Math.min(h - 1, ty + dy));
        this.fireMissile(p, silo, 'atom', y * w + x, 2 + k * 2);
      });
    } else this.fireMissile(p, silo, kind, tile, 0);
    const victim = this.owner[tile];
    const what = scatter ? 'a Scattershot' : kind === 'atom' ? 'an Atom Bomb' : 'a Hydrogen Bomb';
    this.event(`${p.name} launched ${what}${victim ? ' at ' + this.players[victim].name : ''}`, 'nuke', [p.id, victim]);
    return true;
  }

  fireMissile(p, silo, kind, tile, delay) {
    const w = this.w;
    const dx = (tile % w) - (silo.tile % w), dy = ((tile / w) | 0) - ((silo.tile / w) | 0);
    const dist = Math.sqrt(dx * dx + dy * dy);
    const dur = 25 + Math.floor(dist / 5) + delay;
    const m = { id: this.nextId++, type: 'missile', kind, owner: p.id, from: silo.tile, to: tile, t: 0, dur, intercept: -1 };
    // air defense
    for (const s of this.structs.values()) {
      if (s.type !== 'sam' || s.owner === p.id || !this.samShotsLeft(s) || this.allied(s.owner, p.id)) continue;
      const sx = (s.tile % w) - (tile % w), sy = ((s.tile / w) | 0) - ((tile / w) | 0), r = this.samRadius(s);
      if (sx * sx + sy * sy <= r * r) {
        if (!s.shots) s.cooldown = SAM_RELOAD;
        s.shots = (s.shots || 0) + 1;
        m.intercept = Math.floor(dur * 0.78); m.sam = s.tile; m.samOwner = s.owner;
        break;
      }
    }
    this.units.push(m);
  }

  // Antimatter Bomb: the two biggest nations (by land) that aren't the launcher or an
  // ally are wiped off the map.
  antimatterTargets(p) {
    return this.players
      .filter((q) => q && q.alive && q.id !== p.id && !this.allied(p.id, q.id))
      .sort((a, b) => b.tiles - a.tiles || a.id - b.id)
      .slice(0, 2).map((q) => q.id);
  }
  antimatterState(p) {
    if (!this.hasPerk(p, 'antimatter')) return 'Unlock the Antimatter Bomb in the shop';
    if (!p.alive || !p.spawned || this.tick < this.spawnTicks) return 'Not available yet';
    if (p.antimatterUsed) return 'Already used this game';
    if (p.gold < this.costFor(p, 'antimatter')) return 'Not enough gold';
    if (!this.antimatterTargets(p).length) return 'No nations to target';
    return null;
  }
  antimatter(p) {
    if (this.antimatterState(p)) return false;
    p.gold -= this.costFor(p, 'antimatter');
    p.antimatterUsed = true;
    const doomed = this.antimatterTargets(p);
    const D = new Set(doomed);
    // the blasts are drawn where the doomed nations stood
    doomed.forEach((id, i) => {
      const q = this.players[id];
      this.fx.push({ kind: 'antimatter', owner: p.id, flash: i === 0, x: q.sumX / q.tiles, y: q.sumY / q.tiles });
    });
    // wars against the wiped nations end, and the troops come home
    for (const a of this.attacks) if (!a.dead && D.has(a.target)) { this.players[a.attacker].troops += a.troops; a.troops = 0; a.dead = true; }
    const O = this.owner;
    for (let t = 0; t < this.n; t++) if (O[t] && D.has(O[t])) this.conquer(t, 0);
    for (const id of doomed) { const q = this.players[id]; if (q.alive) this.eliminate(q, p.id); }
    const names = doomed.map((id) => this.players[id].name).join(' and ');
    this.event(`${p.name} detonated an Antimatter Bomb — ${names} ${doomed.length === 1 ? 'was' : 'were'} wiped off the map`, 'nuke', [p.id, ...doomed]);
    return true;
  }

  detonate(m) {
    const { radius, inner } = NUKES[m.kind];
    const w = this.w, h = this.h, cx = m.to % w, cy = (m.to / w) | 0;
    const lost = new Map();
    const r2 = radius * radius, i2 = inner * inner;
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const d2 = dx * dx + dy * dy;
      if (d2 > r2) continue;
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const t = y * w + x;
      const s = this.structs.get(t);
      if (s) this.destroyStruct(s);
      const o = this.owner[t];
      if (!o || !this.type[t]) continue;
      if (d2 <= i2 || this.rng.next() < 0.55) {
        lost.set(o, (lost.get(o) || 0) + 1);
        this.conquer(t, 0);
      }
    }
    for (const [o, n] of lost) {
      const q = this.players[o];
      if (!q.alive) continue;
      const frac = n / (n + q.tiles);
      q.troops -= q.troops * Math.min(0.9, frac * 2.5);
      if (o !== m.owner) q.lastAttacker = m.owner;
    }
    // ships caught in the blast
    for (const u of this.units) {
      if (u.type === 'missile' || u.dead) continue;
      const t = u.path[Math.min(u.path.length - 1, Math.floor(u.pi))];
      const dx = (t % w) - cx, dy = ((t / w) | 0) - cy;
      if (dx * dx + dy * dy <= r2) this.killUnit(u);
    }
    this.fx.push({ kind: 'nuke', x: cx, y: cy, r: radius, big: m.kind === 'hydrogen' });
  }

  killUnit(u) {
    if (u.dead) return;
    u.dead = true;
    const p = this.players[u.owner];
    if (u.type === 'boat') p.boats = Math.max(0, p.boats - 1);
    if (u.type === 'battleship') p.battleships = Math.max(0, p.battleships - 1);
  }

  // ------------------------------------------------------------------ units
  unitTile(u) { return u.path[Math.min(u.path.length - 1, Math.floor(u.pi))]; }

  stepUnits() {
    const w = this.w;
    for (const u of this.units) {
      if (u.dead) continue;
      if (u.type === 'boat') {
        u.pi += BOAT_SPEED;
        if (u.pi >= u.path.length - 1) { u.dead = true; this.landBoat(u); }
      } else if (u.type === 'trade') {
        u.pi += 1.5;
        if (u.pi >= u.path.length - 1) {
          u.dead = true;
          const a = this.players[u.owner], b = this.players[u.dest];
          // trade with another nation pays both sides (more with an ally); shipping
          // between your own ports pays you once
          const gold = Math.floor((4000 + u.path.length * 70) * (u.dest !== u.owner && this.allied(u.owner, u.dest) ? 1.5 : 1));
          if (a.alive) a.gold += gold;
          if (u.dest !== u.owner && b && b.alive && this.owner[u.destTile] === u.dest) b.gold += gold;
          this.fx.push({ kind: 'gold', tile: u.path[u.path.length - 1], amount: gold, owner: u.owner });
        }
      } else if (u.type === 'train') {
        u.pi += TRAIN_SPEED;
        const o = this.owner[u.path[Math.min(u.path.length - 1, Math.floor(u.pi))]];
        if (o !== u.owner && !this.allied(o, u.owner)) { u.dead = true; this.railDirty.add(u.owner); continue; } // line cut: reroute
        if (u.pi >= u.path.length - 1) {
          u.dead = true;
          const st = this.structs.get(u.destTile), p = this.players[u.owner];
          if (st && st.owner === u.owner && p.alive) {
            p.gold += u.gold;
            this.fx.push({ kind: 'gold', tile: u.destTile, amount: u.gold, owner: u.owner });
          }
        }
      } else if (u.type === 'battleship') {
        this.stepBattleship(u);
      } else if (u.type === 'missile') {
        u.t++;
        if (u.intercept >= 0 && u.t >= u.intercept) {
          u.dead = true;
          const f = u.t / u.dur;
          const fx = (u.from % w) + ((u.to % w) - (u.from % w)) * f, fy = ((u.from / w) | 0) + (((u.to / w) | 0) - ((u.from / w) | 0)) * f;
          this.fx.push({ kind: 'intercept', x: fx, y: fy, sam: u.sam });
          const sp = this.players[u.samOwner];
          this.event(`${sp ? sp.name + "'s " : ''}Air Defense shot down a missile from ${this.players[u.owner].name}`, 'sam', [u.owner, u.samOwner]);
        } else if (u.t >= u.dur) {
          u.dead = true;
          this.detonate(u);
        }
      }
    }
    if (this.units.some((u) => u.dead)) this.units = this.units.filter((u) => !u.dead);
  }

  stepBattleship(u) {
    const w = this.w;
    if (u.pi < u.path.length - 1) u.pi = Math.min(u.path.length - 1, u.pi + 1);
    u.tile = this.unitTile(u);
    if (u.pi >= u.path.length - 1 && this.rng.next() < 0.08) {
      // new patrol point near the centre
      const cx = u.center % w, cy = (u.center / w) | 0, R = BATTLESHIP.patrol;
      for (let k = 0; k < 6; k++) {
        const x = cx + Math.floor((this.rng.next() * 2 - 1) * R), y = cy + Math.floor((this.rng.next() * 2 - 1) * R);
        if (x < 0 || y < 0 || x >= w || y >= this.h) continue;
        const t = y * w + x;
        if (this.type[t] || this.seaId[t] !== this.seaId[u.tile]) continue;
        const path = this.seaPath([u.tile], (c) => c === t, x, y, 6000); // nearby: give up early if it is round a headland
        if (path) { u.path = path; u.pi = 0; break; }
      }
    }
    if (u.cooldown > 0) { u.cooldown--; return; }
    const x = u.tile % w, y = (u.tile / w) | 0, r2 = BATTLESHIP.range * BATTLESHIP.range;
    let best = null, bd = Infinity;
    for (const v of this.units) {
      if (v.dead || v.owner === u.owner || v.type === 'missile' || v.type === 'train') continue;
      const t = this.unitTile(v);
      const dx = (t % w) - x, dy = ((t / w) | 0) - y, d = dx * dx + dy * dy;
      if (d <= r2 && d < bd && !this.allied(v.owner, u.owner) && !this.atPeace(v.owner, u.owner) && !this.warWait(v.owner, u.owner)) { bd = d; best = v; } // range first: cheap
    }
    if (!best) return;
    u.cooldown = BATTLESHIP.cooldown;
    const tt = this.unitTile(best);
    this.fx.push({ kind: 'shot', from: u.tile, to: tt });
    if (best.type === 'battleship') {
      best.hp -= BATTLESHIP.damage;
      if (best.hp <= 0) { this.killUnit(best); this.event(`${this.players[u.owner].name} sank a battleship of ${this.players[best.owner].name}`, 'naval', [u.owner, best.owner]); }
    } else {
      this.killUnit(best);
      if (best.type === 'trade') this.players[u.owner].gold += 10000;
      if (best.type === 'boat') this.event(`${this.players[u.owner].name} sank a transport of ${this.players[best.owner].name}`, 'naval', [u.owner, best.owner]);
    }
  }

  moveShip(p, unitId, tile) {
    const u = this.units.find((v) => v.id === unitId && v.owner === p.id && v.type === 'battleship');
    if (!u || !(tile >= 0 && tile < this.n) || this.type[tile] || this.seaId[tile] !== this.seaId[u.tile]) return;
    const w = this.w, path = this.seaPath([u.tile], (c) => c === tile, tile % w, (tile / w) | 0);
    if (!path) return;
    u.center = tile; u.path = path; u.pi = 0;
  }

  stepStructures() {
    if (this.railDirty.size) this.rebuildRails();
    this.stepTradeJobs();
    let tradeCount = 0, trainCount = null;
    for (const u of this.units) if (u.type === 'trade') tradeCount++;
    let allPorts = null;
    for (const s of this.structs.values()) {
      if (s.cooldown > 0 && --s.cooldown === 0 && (s.type === 'sam' || s.type === 'silo')) s.shots = 0; // window over: fully reloaded
      if (s.type === 'factory') {
        if (++s.timer < TRAIN_INTERVAL) continue;
        s.timer = 0;
        if (!trainCount) { trainCount = new Map(); for (const u of this.units) if (u.type === 'train' && !u.dead) trainCount.set(u.owner, (trainCount.get(u.owner) || 0) + 1); }
        this.dispatchTrain(s, trainCount);
        continue;
      }
      if (s.type !== 'port') continue;
      s.timer += s.level;
      if (s.timer < TRADE_INTERVAL) continue;
      s.timer = 0;
      if (tradeCount >= MAX_TRADE_SHIPS) continue;
      if (!allPorts) allPorts = [...this.structs.values()].filter((x) => x.type === 'port');
      // any other port on the same sea: another nation's, or one of our own
      const others = allPorts.filter((x) => x !== s && this.shareSea(s.tile, x.tile));
      if (!others.length) continue;
      const dst = others[this.rng.int(others.length)];
      const path = this.tradePath(s.tile, dst.tile);
      if (!path) continue; // no sea route, or queued: the ship sails once it is found
      if (this.sendTrade(s.tile, dst.tile, path)) tradeCount++;
    }
  }

  // ------------------------------------------------------------------ intents
  applyIntent(pid, it) {
    const p = this.players[pid];
    if (!p || !it || typeof it !== 'object') return;
    const tile = Math.floor(+it.tile);
    switch (it.t) {
      case 'spawn':
        if (this.tick >= this.spawnTicks || !p.human) return;
        if (!(tile >= 0 && tile < this.n) || !this.type[tile] || (this.owner[tile] && this.owner[tile] !== pid)) return;
        // release previous spawn
        if (p.spawned) {
          const w = this.w, r = SPAWN_RADIUS + 1, sx = p.spawnTile % w, sy = (p.spawnTile / w) | 0;
          for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
            const x = sx + dx, y = sy + dy;
            if (x < 0 || y < 0 || x >= w || y >= this.h) continue;
            const t = y * w + x;
            if (this.owner[t] === pid) { this.owner[t] = 0; p.tiles--; p.sumX -= x; p.sumY -= y; this.removeBorder(t, p); this.changed.push(t); }
          }
          for (let dy = -r - 1; dy <= r + 1; dy++) for (let dx = -r - 1; dx <= r + 1; dx++) {
            const x = sx + dx, y = sy + dy;
            if (x < 0 || y < 0 || x >= w || y >= this.h) continue;
            this.updateBorder(y * w + x); this.changed.push(y * w + x);
          }
          p.spawned = false;
        }
        this.spawnAt(p, tile);
        p.alive = true;
        return;
      case 'attack': return this.launchAttack(p, tile, it.ratio);
      case 'reinforce': return void this.reinforce(p);
      case 'build': return void this.build(p, String(it.kind), tile);
      case 'nuke': return void this.launchNuke(p, String(it.kind), tile);
      case 'antimatter': return void this.antimatter(p);
      case 'move': return this.moveShip(p, Math.floor(+it.unit), tile);
      case 'retreat': {
        for (const a of this.attacks) if (a.attacker === pid && a.target === Math.floor(+it.target) && !a.dead) { p.troops += a.troops * 0.75; a.troops = 0; a.dead = true; }
        return;
      }
      case 'upgrade': return void this.upgrade(p, tile);
      case 'ally': return this.requestAlliance(p, Math.floor(+it.target));
      case 'unally': return this.breakAlliance(p, Math.floor(+it.target));
      case 'war': return void this.declareWar(p, Math.floor(+it.target));
      case 'gold': return this.requestGold(p, Math.floor(+it.target));
      case 'answer': return this.answerRequest(p, Math.floor(+it.req), !!it.accept, Math.max(0, Math.min(1, +it.ratio || 0)));
      case 'callWar': return this.callAllies(p, Math.floor(+it.target));
      case 'peace': return this.proposePeace(p, Math.floor(+it.target), it.gold, it.troops);
      case 'leave':
        if (p.human) { p.isBot = true; p.diff = 'medium'; p.left = true; this.event(`${p.name} left the game`, 'info', [pid]); }
        return;
    }
  }

  reinforceState(p) {
    if (!this.hasPerk(p, 'reinforce')) return 'Unlock Reinforcements in the shop';
    if (!p.alive || !p.spawned || this.tick < this.spawnTicks) return 'Not available yet';
    if (this.tick < p.reinforceAt) return 'Reinforcements arrive again in ' + Math.ceil((p.reinforceAt - this.tick) / TICKS_PER_SEC) + 's';
    if (p.gold < REINFORCE_COST) return 'Not enough gold';
    const max = this.maxTroops(p);
    if (p.troops >= max * REINFORCE_CAP) return 'Your army is already at full strength';
    return null;
  }

  reinforce(p) {
    if (this.reinforceState(p)) return false;
    const max = this.maxTroops(p);
    const add = Math.min(max * REINFORCE_SHARE, max * REINFORCE_CAP - p.troops);
    p.gold -= REINFORCE_COST;
    p.troops += add;
    p.reinforceAt = this.tick + REINFORCE_COOLDOWN;
    this.fx.push({ kind: 'reinforce', owner: p.id, amount: add });
    return true;
  }

  // ------------------------------------------------------------------ main step
  step() {
    if (this.over) return;
    this.tick++;
    if (this.tick < this.spawnTicks) return;
    if (this.tick === this.spawnTicks) this.endSpawnPhase();

    for (let i = 1; i < this.players.length; i++) {
      const p = this.players[i];
      if (!p.alive || !p.spawned) continue;
      const max = this.maxTroops(p);
      const t = p.troops;
      let g;
      if (t < max) g = (10 + Math.sqrt(t) * Math.sqrt(Math.sqrt(t)) / 12) * (1 - t / max) * this.growthMult(p);
      else g = -(t - max) * 0.004;
      p.troops = t + g;
      p.troopRate = g * TICKS_PER_SEC;
      const gold = this.goldPerTick(p);
      p.gold += gold;
      p.goldRate = gold * TICKS_PER_SEC;
    }
    for (const a of this.attacks) this.stepAttack(a);
    if (this.attacks.some((a) => a.dead)) this.attacks = this.attacks.filter((a) => !a.dead);
    this.stepUnits();
    this.stepStructures();
    for (let i = 1; i < this.players.length; i++) {
      const p = this.players[i];
      if (!p.alive || !p.isBot) continue;
      const think = DIFFICULTY[p.diff]?.think ?? 10;
      if ((this.tick + p.thinkOffset) % think === 0) botThink(this, p);
    }
    if (this.requests.length && this.tick % 5 === 0) this.requests = this.requests.filter((r) => this.tick - r.tick < ALLY_REQUEST_TICKS);
    if (this.tick % 10 === 0) this.checkWin();
  }

  endSpawnPhase() {
    for (let i = 1; i < this.players.length; i++) {
      const p = this.players[i];
      if (p.spawned) continue;
      for (let k = 0; k < 2000 && !p.spawned; k++) {
        const t = this.rng.int(this.n);
        if (!this.type[t] || this.owner[t]) continue;
        // keep some distance from others
        const w = this.w, x = t % w, y = (t / w) | 0;
        let ok = true;
        for (let dy = -8; dy <= 8 && ok; dy += 4) for (let dx = -8; dx <= 8 && ok; dx += 4) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < w && yy < this.h && this.owner[yy * w + xx]) ok = false;
        }
        if (ok || k > 1500) this.spawnAt(p, t);
      }
      if (!p.spawned) p.alive = false;
    }
    this.event('The war begins!', 'info', []);
  }

  checkWin() {
    let best = null, alive = 0;
    for (let i = 1; i < this.players.length; i++) {
      const p = this.players[i];
      if (!p.alive) continue;
      alive++;
      if (!best || p.tiles > best.tiles) best = p;
    }
    if (!best) return;
    if (best.tiles >= this.landTotal * WIN_SHARE || alive === 1 || this.tick >= this.maxTicks) {
      this.over = true;
      this.winner = best.id;
      this.event(`${best.name} has won the war!`, 'win', [best.id]);
    }
  }

  // ------------------------------------------------------------------ queries for UI
  ranking() {
    return this.players.filter((p) => p && p.alive).sort((a, b) => b.tiles - a.tiles || a.id - b.id);
  }

  hash() {
    let h = this.tick | 0;
    for (let i = 1; i < this.players.length; i++) {
      const p = this.players[i];
      h = (Math.imul(h, 31) + p.tiles) | 0;
      h = (Math.imul(h, 31) + Math.floor(p.troops)) | 0;
      h = (Math.imul(h, 31) + Math.floor(p.gold)) | 0;
    }
    return h >>> 0;
  }
}
