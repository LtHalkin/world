// Deterministic game simulation. Runs identically on every client (lockstep).
import {
  TERRAIN_COST, DIFFICULTY, BUILDINGS, UNITS_BUY, buildCost, CITY_TROOPS, FACTORY_GOLD, PORT_GOLD,
  DEFENSE_RADIUS, DEFENSE_MULT, SAM_RADIUS, SAM_COOLDOWN, SILO_COOLDOWN, STRUCT_SPACING, NUKES,
  BOAT_SPEED, MAX_BOATS, TRADE_INTERVAL, BATTLESHIP, SPAWN_RADIUS, REINFORCE_COST, REINFORCE_SHARE, REINFORCE_COOLDOWN, REINFORCE_CAP, START_TROOPS, START_GOLD, WIN_SHARE, TICKS_PER_SEC,
} from './constants.js';
import { RNG, Heap } from './util.js';
import { botThink } from './ai.js';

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

    for (const hmn of cfg.humans || []) this.addPlayer(hmn.name, false, null);
    const nationList = map.nations.slice(0, Math.max(0, Math.min(cfg.nations ?? 40, map.nations.length)));
    for (const nat of nationList) {
      const p = this.addPlayer(nat.name, true, cfg.difficulty || 'medium');
      this.spawnAt(p, nat.y * w + nat.x);
    }
  }

  // ------------------------------------------------------------------ players
  addPlayer(name, isBot, diff) {
    const id = this.players.length;
    const p = {
      id, name: String(name).slice(0, 24), isBot, diff, human: !isBot,
      troops: START_TROOPS, gold: START_GOLD, tiles: 0, border: [], alive: true, spawned: false,
      sumX: 0, sumY: 0, spawnTile: -1, boats: 0, lastAttacker: 0, thinkOffset: id % 10,
      s: { city: [], factory: [], port: [], defense: [], sam: [], silo: [] }, battleships: 0,
      troopRate: 0, goldRate: 0, elimTick: 0, killedBy: 0, reinforceAt: 0,
    };
    this.players.push(p);
    return p;
  }

  maxTroops(p) {
    return 20000 + p.tiles * 18 + Math.sqrt(p.tiles) * 1200 + p.s.city.length * CITY_TROOPS;
  }
  goldPerTick(p) {
    return 5 + p.tiles * 0.12 + Math.sqrt(p.tiles) * 2 + p.s.factory.length * FACTORY_GOLD + p.s.port.length * PORT_GOLD;
  }
  growthMult(p) { return p.isBot ? DIFFICULTY[p.diff]?.growth ?? 1 : 1; }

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
    const def = this.defended(t, tgt) ? DEFENSE_MULT : 1;
    return (30 + density * 1.25) * tm * def;
  }

  defended(t, p) {
    const list = p.s.defense;
    if (!list.length) return false;
    const w = this.w, x = t % w, y = (t / w) | 0, r2 = DEFENSE_RADIUS * DEFENSE_RADIUS;
    for (const s of list) {
      const dx = (s.tile % w) - x, dy = ((s.tile / w) | 0) - y;
      if (dx * dx + dy * dy <= r2) return true;
    }
    return false;
  }

  launchAttack(p, tile, ratio) {
    if (!p.alive || !p.spawned || this.tick < this.spawnTicks) return;
    if (!(tile >= 0 && tile < this.n) || !this.type[tile]) return;
    const tid = this.owner[tile];
    if (tid === p.id) return;
    if (tid && !this.players[tid].alive) return;
    ratio = Math.max(0.01, Math.min(1, +ratio || 0.25));
    const troops = Math.floor(p.troops * ratio);
    if (troops < 1) return;
    if (this.bordersPlayer(p, tid)) {
      p.troops -= troops;
      this.addAttack(p, tid, troops);
    } else {
      this.launchBoat(p, tile, troops);
    }
  }

  addAttack(p, tid, troops) {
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
    if (a) { a.troops += troops; this.seedAttack(a, p); return; }
    a = { id: this.nextId++, attacker: p.id, target: tid, troops, heap: new Heap(256), dead: false };
    this.attacks.push(a);
    this.seedAttack(a, p);
  }

  seedAttack(a, p) {
    const w = this.w, h = this.h, O = this.owner, T = this.type, tid = a.target;
    const base = a.heap.size ? a.heap.peekKey() : 0;
    for (const t of p.border) {
      const x = t % w, y = (t / w) | 0;
      if (x > 0 && O[t - 1] === tid && T[t - 1]) a.heap.push(base + this.rng.next() * 2, t - 1);
      if (x < w - 1 && O[t + 1] === tid && T[t + 1]) a.heap.push(base + this.rng.next() * 2, t + 1);
      if (y > 0 && O[t - w] === tid && T[t - w]) a.heap.push(base + this.rng.next() * 2, t - w);
      if (y < h - 1 && O[t + w] === tid && T[t + w]) a.heap.push(base + this.rng.next() * 2, t + w);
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
    const w = this.w, h = this.h, O = this.owner, T = this.type, tid = a.target;
    let budget = 1 + Math.floor(a.heap.size / 5);
    if (budget > 320) budget = 320;
    while (budget > 0 && a.heap.size > 0) {
      const pri = a.heap.peekKey();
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
      if (x > 0 && O[t - 1] === tid && T[t - 1]) a.heap.push(pri + TERRAIN_COST[T[t - 1]] + this.rng.next() * 2, t - 1);
      if (x < w - 1 && O[t + 1] === tid && T[t + 1]) a.heap.push(pri + TERRAIN_COST[T[t + 1]] + this.rng.next() * 2, t + 1);
      if (y > 0 && O[t - w] === tid && T[t - w]) a.heap.push(pri + TERRAIN_COST[T[t - w]] + this.rng.next() * 2, t - w);
      if (y < h - 1 && O[t + w] === tid && T[t + w]) a.heap.push(pri + TERRAIN_COST[T[t + w]] + this.rng.next() * 2, t + w);
      if (tgt && !tgt.alive) break;
    }
    if (a.troops < 1 || a.heap.size === 0 || (tgt && !tgt.alive)) {
      p.troops += a.troops;
      a.troops = 0;
      a.dead = true;
    }
  }

  // ------------------------------------------------------------------ naval
  // BFS over water starting at `startWater`, stopping when `goal(waterTile)` is true.
  // Returns path array [goalTile ... startWater] or null.
  waterSearch(starts, goal, maxNodes = 400000, eightDir = true) {
    const w = this.w, h = this.h, T = this.type, M = this.mark, Q = this.queue, P = this.parent;
    const st = ++this.stamp;
    let qh = 0, qt = 0;
    for (const s of starts) { if (T[s] || M[s] === st) continue; M[s] = st; P[s] = -1; Q[qt++] = s; }
    while (qh < qt && qt < maxNodes) {
      const c = Q[qh++];
      if (goal(c)) {
        const path = [];
        for (let k = c; k !== -1; k = P[k]) path.push(k);
        return path;
      }
      const x = c % w, y = (c / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          if (!eightDir && dx && dy) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (T[j] || M[j] === st) continue;
          if (dx && dy && T[y * w + xx] && T[yy * w + x]) continue; // no squeezing between diagonal land
          M[j] = st; P[j] = c; Q[qt++] = j;
        }
      }
    }
    return null;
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
    if (p.boats >= MAX_BOATS) return false;
    const shore = this.nearestShore(tile);
    if (shore < 0) return false;
    const pid = p.id, O = this.owner;
    const goal = (c) => {
      const w = this.w, x = c % w, y = (c / w) | 0;
      return (x > 0 && O[c - 1] === pid) || (x < w - 1 && O[c + 1] === pid) || (y > 0 && O[c - w] === pid) || (y < this.h - 1 && O[c + w] === pid);
    };
    const path = this.waterSearch(this.waterNeighbors(shore), goal);
    if (!path) return false;
    p.troops -= troops;
    p.boats++;
    this.units.push({ id: this.nextId++, type: 'boat', owner: pid, path, pi: 0, troops, land: shore, targetOwner: O[shore] });
    return true;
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
    this.addAttack(p, own, u.troops - cost);
  }

  tradePath(a, b) {
    const key = a * 1000003 + b;
    let path = this.pathCache.get(key);
    if (path !== undefined) return path;
    const targets = new Set(this.waterNeighbors(b));
    path = this.waterSearch(this.waterNeighbors(a), (c) => targets.has(c), 300000);
    if (path) path.reverse();
    if (this.pathCache.size > 300) this.pathCache.clear();
    this.pathCache.set(key, path);
    return path;
  }

  // ------------------------------------------------------------------ structures
  structCount(p, type) {
    if (type === 'battleship') return p.battleships;
    if (type === 'atom' || type === 'hydrogen') return 0;
    return p.s[type].length;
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
    const s = { id: this.nextId++, type, owner: p.id, tile, cooldown: 0, timer: this.nextId % TRADE_INTERVAL };
    this.structs.set(tile, s);
    p.s[type].push(s);
    return true;
  }

  transferStruct(s, id) {
    const old = this.players[s.owner], np = this.players[id];
    const i = old.s[s.type].indexOf(s);
    if (i >= 0) old.s[s.type].splice(i, 1);
    s.owner = id;
    np.s[s.type].push(s);
  }

  destroyStruct(s) {
    const old = this.players[s.owner];
    const i = old.s[s.type].indexOf(s);
    if (i >= 0) old.s[s.type].splice(i, 1);
    this.structs.delete(s.tile);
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
    if (!NUKES[kind] || !p.alive || this.tick < this.spawnTicks) return false;
    if (!(tile >= 0 && tile < this.n)) return false;
    const cost = this.costFor(p, kind);
    if (p.gold < cost) return false;
    const silo = this.nearestOf(p.s.silo, tile, (s) => s.cooldown <= 0);
    if (!silo) return false;
    p.gold -= cost;
    silo.cooldown = SILO_COOLDOWN;
    const w = this.w;
    const dx = (tile % w) - (silo.tile % w), dy = ((tile / w) | 0) - ((silo.tile / w) | 0);
    const dist = Math.sqrt(dx * dx + dy * dy);
    const dur = 25 + Math.floor(dist / 5);
    const m = { id: this.nextId++, type: 'missile', kind, owner: p.id, from: silo.tile, to: tile, t: 0, dur, intercept: -1 };
    // air defense
    const r2 = SAM_RADIUS * SAM_RADIUS;
    for (const s of this.structs.values()) {
      if (s.type !== 'sam' || s.owner === p.id || s.cooldown > 0) continue;
      const sx = (s.tile % w) - (tile % w), sy = ((s.tile / w) | 0) - ((tile / w) | 0);
      if (sx * sx + sy * sy <= r2) { s.cooldown = SAM_COOLDOWN; m.intercept = Math.floor(dur * 0.78); m.sam = s.tile; m.samOwner = s.owner; break; }
    }
    this.units.push(m);
    const victim = this.owner[tile];
    this.event(`${p.name} launched ${kind === 'atom' ? 'an Atom Bomb' : 'a Hydrogen Bomb'}${victim ? ' at ' + this.players[victim].name : ''}`, 'nuke', [p.id, victim]);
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
          const gold = 4000 + u.path.length * 70;
          if (a.alive) a.gold += gold;
          if (b && b.alive && this.owner[u.destTile] === u.dest) b.gold += gold;
          this.fx.push({ kind: 'gold', tile: u.path[u.path.length - 1], amount: gold, owner: u.owner });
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
        if (this.type[t]) continue;
        const path = this.waterSearch([t], (c) => c === u.tile, 25000);
        if (path) { u.path = path; u.pi = 0; break; }
      }
    }
    if (u.cooldown > 0) { u.cooldown--; return; }
    const x = u.tile % w, y = (u.tile / w) | 0, r2 = BATTLESHIP.range * BATTLESHIP.range;
    let best = null, bd = Infinity;
    for (const v of this.units) {
      if (v.dead || v.owner === u.owner || v.type === 'missile') continue;
      const t = this.unitTile(v);
      const dx = (t % w) - x, dy = ((t / w) | 0) - y, d = dx * dx + dy * dy;
      if (d <= r2 && d < bd) { bd = d; best = v; }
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
    if (!u || !(tile >= 0 && tile < this.n) || this.type[tile]) return;
    const path = this.waterSearch([tile], (c) => c === u.tile, 300000);
    if (!path) return;
    u.center = tile; u.path = path; u.pi = 0;
  }

  stepStructures() {
    let tradeCount = 0;
    for (const u of this.units) if (u.type === 'trade') tradeCount++;
    let allPorts = null;
    for (const s of this.structs.values()) {
      if (s.cooldown > 0) s.cooldown--;
      if (s.type !== 'port') continue;
      s.timer++;
      if (s.timer < TRADE_INTERVAL) continue;
      s.timer = 0;
      if (tradeCount >= 90) continue;
      if (!allPorts) allPorts = [...this.structs.values()].filter((x) => x.type === 'port');
      const others = allPorts.filter((x) => x.owner !== s.owner);
      if (!others.length) continue;
      const dst = others[this.rng.int(others.length)];
      const path = this.tradePath(s.tile, dst.tile);
      if (!path || path.length < 2) continue;
      this.units.push({ id: this.nextId++, type: 'trade', owner: s.owner, dest: dst.owner, destTile: dst.tile, path, pi: 0 });
      tradeCount++;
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
      case 'move': return this.moveShip(p, Math.floor(+it.unit), tile);
      case 'retreat': {
        for (const a of this.attacks) if (a.attacker === pid && a.target === Math.floor(+it.target) && !a.dead) { p.troops += a.troops * 0.75; a.troops = 0; a.dead = true; }
        return;
      }
      case 'leave':
        if (p.human) { p.isBot = true; p.diff = 'medium'; p.left = true; this.event(`${p.name} left the game`, 'info', [pid]); }
        return;
    }
  }

  reinforceState(p) {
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
