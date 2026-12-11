// Bot (nation) AI. Deterministic: uses only the game RNG.
import { DIFFICULTY, NUKES } from './constants.js';

function randomOwnTile(g, p, tries = 40) {
  const w = g.w, cx = p.sumX / p.tiles, cy = p.sumY / p.tiles, spread = Math.sqrt(p.tiles) * 0.9 + 2;
  for (let k = 0; k < tries; k++) {
    const x = Math.floor(cx + (g.rng.next() * 2 - 1) * spread), y = Math.floor(cy + (g.rng.next() * 2 - 1) * spread);
    if (x < 0 || y < 0 || x >= w || y >= g.h) continue;
    const t = y * w + x;
    if (g.owner[t] === p.id) return t;
  }
  return p.border.length ? p.border[g.rng.int(p.border.length)] : -1;
}

function pickBuildTile(g, p, type) {
  for (let k = 0; k < 12; k++) {
    let t;
    if (type === 'port') {
      t = p.border[g.rng.int(p.border.length)];
      if (!g.coastal[t]) continue;
    } else if (type === 'defense') {
      t = p.border[g.rng.int(p.border.length)];
      if (g.coastal[t]) continue;
    } else if (type === 'sam') {
      // cover something worth protecting that no SAM of ours covers yet
      const assets = [...p.s.silo, ...p.s.city, ...p.s.factory, ...p.s.port];
      if (!assets.length) { t = randomOwnTile(g, p, 10); }
      else {
        const a = assets[g.rng.int(assets.length)], w = g.w, ax = a.tile % w, ay = (a.tile / w) | 0;
        if (p.s.sam.some((s) => { const dx = (s.tile % w) - ax, dy = ((s.tile / w) | 0) - ay, r = g.samRadius(s) * 0.6; return dx * dx + dy * dy <= r * r; })) continue;
        // buildings need more than STRUCT_SPACING (4) tiles between them, so aim 5-9 away
        const dx = g.rng.int(19) - 9, dy = g.rng.int(19) - 9;
        if (Math.abs(dx) < 5 && Math.abs(dy) < 5) continue;
        const x = ax + dx, y = ay + dy;
        if (x < 0 || y < 0 || x >= w || y >= g.h) continue;
        t = y * w + x;
        if (g.owner[t] !== p.id) continue;
      }
    } else t = randomOwnTile(g, p, 10);
    if (t >= 0 && !g.canBuild(p, type, t)) return t;
  }
  return -1;
}

function tryBuild(g, p, D, enemies) {
  const s = p.s;
  const wants = [];
  const has = (t) => D.builds.includes(t);
  if (has('city') && s.city.length < 1 + p.tiles / 900) wants.push('city', 'city');
  if (has('factory') && s.factory.length < 1 + p.tiles / 1400) wants.push('factory');
  if (has('port') && s.port.length < 1 + p.tiles / 3000 && p.border.some((t) => g.coastal[t])) wants.push('port');
  if (has('defense') && enemies && s.defense.length < 1 + p.tiles / 700) wants.push('defense');
  if (has('silo') && s.silo.length < 1 && p.tiles > 1500) wants.push('silo');
  if (has('sam') && s.sam.length < p.tiles / 1500) wants.push('sam');
  if (!wants.length) return;
  const type = wants[g.rng.int(wants.length)];
  if (p.gold < g.costFor(p, type)) return;
  // upgrade an existing building half of the time (same cost as a new one)
  if (s[type].length && g.rng.next() < 0.5) {
    const b = s[type][g.rng.int(s[type].length)];
    if (g.upgrade(p, b.tile)) return;
  }
  const t = pickBuildTile(g, p, type);
  if (t >= 0) g.build(p, type, t);
}

// ---- diplomacy -------------------------------------------------------------
const ALLY_ACCEPT = { easy: 0.7, medium: 0.5, hard: 0.35, insane: 0.2 };

export function botAnswerAlliance(g, bot, from) {
  if (bot.lastAttacker === from.id && g.tick - from.lastAttackTick < 600) return false; // recently attacked us
  if (g.alliesOf(bot.id).length >= 3) return false;
  let chance = ALLY_ACCEPT[bot.diff] ?? 0.5;
  if (from.troops > bot.troops * 1.5) chance += 0.25;      // fear of a stronger neighbour
  if (from.troops < bot.troops * 0.4) chance -= 0.2;       // not worth it
  return g.rng.next() < chance;
}

const CALL_ACCEPT = { easy: 0.8, medium: 0.7, hard: 0.6, insane: 0.5 };
// an ally asks us to fight a nation with them
export function botAnswerCall(g, bot, from, target) {
  if (g.allied(bot.id, target.id)) return false;
  let chance = CALL_ACCEPT[bot.diff] ?? 0.7;
  if (g.bordersPlayer(bot, target.id)) chance += 0.15;
  if (target.troops > bot.troops + from.troops) chance -= 0.35;   // a losing fight
  if (g.enemiesOf(bot.id).length >= 3) chance -= 0.25; // busy elsewhere
  return g.rng.next() < chance;
}

// How likely a bot is to accept peace terms (positive % = the bot pays).
// Losing bots pay to stop the war; winning bots want paying; long wars wear everyone down.
export function peaceChance(g, bot, from, gold, troops) {
  const r = bot.troops / Math.max(1, from.troops);
  const pay = Math.max(0, gold, troops), get = Math.max(0, -gold, -troops);
  let c;
  if (r < 0.6) c = pay <= 25 ? 0.85 : pay <= 50 ? 0.5 : 0.1;
  else if (r < 1.5) c = pay === 0 ? (get > 0 ? 0.9 : 0.5) : pay <= 10 ? 0.3 : 0.05;
  else c = get >= 25 ? 0.85 : get >= 10 ? 0.6 : pay === 0 ? 0.15 : 0.02;
  const w = g.warEntry(bot.id, from.id);
  if (w) c += Math.min(0.3, (g.tick - w.since) / 10000);
  return Math.max(0, Math.min(0.97, c));
}
export function botAnswerPeace(g, bot, from, gold, troops) {
  return g.rng.next() < peaceChance(g, bot, from, gold, troops);
}

export function botAnswerGold(g, bot, from) {
  return bot.gold >= 1000 && g.rng.next() < (bot.diff === 'insane' ? 0.5 : 0.85);
}

function diplomacy(g, p, enemies) {
  // ask a much stronger neighbour for peace now and then
  if (g.rng.next() < 0.04) {
    for (const id of enemies.keys()) {
      const q = g.players[id];
      if (q.troops > p.troops * 1.6 && !g.allied(p.id, id) && !g.pendingRequest('ally', p.id, id) && g.tick - ((p.askedAt || (p.askedAt = {}))[id] ?? -1e9) > 900) {
        p.askedAt[id] = g.tick;
        g.requestAlliance(p, id);
        break;
      }
    }
  }
  // now and then turn on a much weaker neighbouring ally: declare war openly
  // (fighting starts after the countdown, no betrayal penalty)
  if (p.diff !== 'easy' && g.rng.next() < 0.006) {
    for (const id of g.alliesOf(p.id)) {
      const q = g.players[id], al = g.alliances.get(g.pairKey(p.id, id));
      if (al && g.tick - al.since > 1500 && q.troops < p.troops * 0.45 && g.bordersPlayer(p, id)) {
        g.declareWar(p, id);
        break;
      }
    }
  }
  // nations at peace: a much stronger one may tear the treaty up after a while
  if (p.diff !== 'easy' && g.rng.next() < 0.004) {
    for (const [k, pc] of g.peace) {
      const id = Math.floor(k / 65536) === p.id ? k % 65536 : k % 65536 === p.id ? Math.floor(k / 65536) : 0;
      if (!id) continue;
      const q = g.players[id];
      if (g.tick - pc.since > 2400 && q.troops < p.troops * 0.5 && g.bordersPlayer(p, id)) { g.declareWar(p, id); break; }
    }
  }
  // wars: sue for peace when losing, demand tribute when winning, settle old wars
  if (g.rng.next() < 0.02) {
    for (const id of g.enemiesOf(p.id)) {
      const q = g.players[id], w = g.warEntry(p.id, id);
      if (!w || g.tick - w.since < 600 || g.tick - (w.peaceAt[p.id] ?? -1e9) < 1200) continue;
      const r = p.troops / Math.max(1, q.troops);
      if (r < 0.5) g.proposePeace(p, id, g.rng.next() < 0.5 ? -10 : -25, r < 0.25 && g.rng.next() < 0.5 ? -10 : 0);
      else if (r > 2.5 && g.rng.next() < 0.5) g.proposePeace(p, id, 25, g.rng.next() < 0.3 ? 10 : 0);
      else if (g.tick - w.since > 3000 && g.rng.next() < 0.3) g.proposePeace(p, id, 0, 0);
      else continue;
      break;
    }
  }
  // occasionally ask allies for gold
  if (g.rng.next() < 0.01) {
    const allies = g.alliesOf(p.id);
    if (allies.length) g.requestGold(p, allies[g.rng.int(allies.length)]);
  }
  // answer pending requests from players (bots answer straight away, but a human
  // who left the game is now a bot and may still have requests waiting)
  for (const r of g.requests) if (r.to === p.id) { g.answerRequest(p, r.id, r.kind === 'ally' ? botAnswerAlliance(g, p, g.players[r.from]) : r.kind === 'peace' ? botAnswerPeace(g, p, g.players[r.from], r.gold, r.troops) : r.kind === 'war' ? botAnswerCall(g, p, g.players[r.from], g.players[r.target]) : botAnswerGold(g, p, g.players[r.from]), (DIFFICULTY[p.diff] || DIFFICULTY.medium).ratio); break; }
}

function tryNuke(g, p, D, enemyIds) {
  if (!D.nukes.length || !p.s.silo.length) return;
  const kind = D.nukes.includes('hydrogen') && p.gold >= g.costFor(p, 'hydrogen') && g.rng.next() < 0.5 ? 'hydrogen' : 'atom';
  if (p.gold < g.costFor(p, kind) * 1.3) return;
  // target: the biggest threat — strongest neighbour or the leader
  let target = null;
  for (const id of enemyIds) { const q = g.players[id]; if (q.alive && (!target || q.tiles > target.tiles)) target = q; }
  const leader = g.ranking()[0];
  if (leader && leader.id !== p.id && !g.allied(p.id, leader.id) && leader.tiles > g.landTotal * 0.12 && (!target || leader.tiles > target.tiles * 2)) target = leader;
  if (!target || target.tiles < 400) return;
  // aim at a structure if possible, otherwise at the heartland
  const all = [...target.s.city, ...target.s.factory, ...target.s.silo].filter((s) => g.launcherFor(p, s.tile).silo);
  let tile = all.length ? all[g.rng.int(all.length)].tile : -1;
  for (let k = 0; tile < 0 && k < 6; k++) {
    const t = randomOwnTile(g, target, 20);
    if (t >= 0 && g.launcherFor(p, t).silo) tile = t;
  }
  if (tile >= 0) g.launchNuke(p, kind, tile);
}

export function botThink(g, p) {
  const D = DIFFICULTY[p.diff] || DIFFICULTY.medium;
  const rng = g.rng;
  if (!p.border.length) return;

  // look around our border
  const B = p.border, w = g.w, h = g.h, O = g.owner, T = g.type;
  const samples = Math.min(B.length, 70);
  let freeTile = -1, coast = false;
  const enemies = new Map();
  for (let k = 0; k < samples; k++) {
    const t = B[rng.int(B.length)];
    const x = t % w, y = (t / w) | 0;
    const nb = [x > 0 ? t - 1 : -1, x < w - 1 ? t + 1 : -1, y > 0 ? t - w : -1, y < h - 1 ? t + w : -1];
    for (const j of nb) {
      if (j < 0) continue;
      if (!T[j]) { coast = true; continue; }
      const o = O[j];
      if (o === p.id) continue;
      if (o === 0) freeTile = j;
      else if (g.canFight(p.id, o)) enemies.set(o, j);
    }
  }

  diplomacy(g, p, enemies);
  if (rng.next() < D.buildChance * 0.6) tryBuild(g, p, D, enemies.size > 0);
  if (rng.next() < 0.25) tryNuke(g, p, D, [...enemies.keys()]);
  if (D.warships && p.s.port.length && p.battleships < 1 + p.tiles / 6000 && p.gold > g.costFor(p, 'battleship') * 2 && rng.next() < 0.1) {
    const port = p.s.port[rng.int(p.s.port.length)];
    g.build(p, 'battleship', port.tile);
  }

  const max = g.maxTroops(p);
  // stronger bots buy reinforcements when rich and low on troops
  if (D.nukes.length && p.gold > 2500000 && p.troops < max * 0.5 && rng.next() < 0.5) g.reinforce(p);
  if (p.troops < max * D.ready) return;

  // fight the war we joined for an ally
  const war = p.focus && g.tick < p.focus.until && g.atWarWith(p.id, p.focus.target) && g.canFight(p.id, p.focus.target) ? p.focus : null;
  if (war && g.players[war.target].alive && rng.next() < 0.7) {
    if (enemies.has(war.target)) { g.launchAttack(p, enemies.get(war.target), D.ratio); return; }
    if (D.boats && p.boats < 2 && rng.next() < 0.3) { g.assault(p, war.target, D.ratio); return; }
  }
  // expand into free land first
  if (freeTile >= 0 && (rng.next() < 0.85 || !enemies.size)) {
    g.launchAttack(p, freeTile, D.ratio);
    return;
  }
  if (enemies.size) {
    // retaliate first, otherwise the weakest neighbour
    let target = 0;
    if (p.lastAttacker && enemies.has(p.lastAttacker) && g.players[p.lastAttacker].alive) target = p.lastAttacker;
    else {
      let bestScore = Infinity;
      for (const id of enemies.keys()) {
        const q = g.players[id];
        const score = q.troops / Math.max(1, q.tiles) + q.troops * 0.0002;
        if (score < bestScore) { bestScore = score; target = id; }
      }
    }
    const q = g.players[target];
    const restless = p.troops >= max * 0.93 && rng.next() < 0.5; // use it or lose it
    if (q && (p.troops > q.troops * D.advantage || restless)) {
      g.launchAttack(p, enemies.get(target), D.ratio);
      // now and then bring our allies into the fight
      if (q.tiles > 300 && g.tick - p.calledAt > 1500 && rng.next() < 0.05 && g.alliesOf(p.id).length) g.callAllies(p, target);
      return;
    }
  }
  // nothing to do on land: try a naval invasion
  if (D.boats && coast && p.boats < 2 && rng.next() < 0.25) {
    for (let k = 0; k < 15; k++) {
      const t = rng.int(g.n);
      if (!T[t] || O[t] === p.id) continue;
      const o = O[t];
      if (o && (!g.canFight(p.id, o) || g.players[o].troops > p.troops * D.ratio * 0.8)) continue;
      const dx = (t % w) - p.sumX / p.tiles, dy = ((t / w) | 0) - p.sumY / p.tiles;
      if (dx * dx + dy * dy > 220 * 220) continue;
      if (g.launchBoat(p, t, Math.floor(p.troops * D.ratio))) return;
      break;
    }
  }
}

export { NUKES };
