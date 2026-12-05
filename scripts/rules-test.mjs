// Rule checks: alliances, gold requests, betrayal, upgrades, railways, air defense,
// missile launchers, trade between ports and account unlocks.
import fs from 'node:fs';
import { Game } from '../public/js/engine/game.js';
const meta = JSON.parse(fs.readFileSync('public/map.json', 'utf8'));
const map = { ...meta, terrain: new Uint8Array(fs.readFileSync('public/map.bin')) };
const g = new Game(map, { seed: 7, humans: [{ name: 'A' }, { name: 'B' }], nations: 10, difficulty: 'medium', duration: 20, spawnSeconds: 1 });
g.applyIntent(1, { t: 'spawn', tile: 150 * g.w + 520 }); g.applyIntent(2, { t: 'spawn', tile: 150 * g.w + 532 });
for (let i = 0; i < 400; i++) g.step();
// make A and B neighbours
for (let x = 520; x <= 532; x++) for (let y = 148; y <= 152; y++) { const t = y * g.w + x; if (g.type[t]) g.conquer(t, x < 526 ? 1 : 2); }
const A = g.players[1], B = g.players[2];
let failed = 0;
const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) failed++; };
g.applyIntent(1, { t: 'ally', target: 2 });
const req = g.requests.find((r) => r.kind === 'ally');
ok(req && req.to === 2, 'human ally request pending');
g.applyIntent(2, { t: 'answer', req: req.id, accept: true });
ok(g.allied(1, 2), 'alliance formed');
A.gold = 1000; B.gold = 500000;
g.applyIntent(1, { t: 'gold', target: 2 });
const gr = g.requests.find((r) => r.kind === 'gold');
g.applyIntent(2, { t: 'answer', req: gr.id, accept: true });
ok(A.gold === 51000 && B.gold === 450000, 'gold 10% transferred ' + A.gold + ' ' + B.gold);
g.applyIntent(1, { t: 'gold', target: 2 });
ok(!g.requests.some((r) => r.kind === 'gold'), 'gold request cooldown');
const bt = B.border.find((t) => [t - 1, t + 1, t - g.w, t + g.w].some((n) => g.owner[n] === 1)) ?? B.border[0];
const before = g.attacks.length;
g.applyIntent(1, { t: 'attack', tile: bt, ratio: 0.5 });
ok(g.attacks.length === before && A.boats === 0, 'cannot attack ally');
g.applyIntent(1, { t: 'unally', target: 2 });
ok(!g.allied(1, 2), 'alliance broken');
A.troops = 100000; const bT = B.troops;
g.applyIntent(1, { t: 'attack', tile: bt, ratio: 0.2 });
ok(Math.round(B.troops - bT) === 50000, 'betrayal: 50% troops to victim (' + Math.round(B.troops - bT) + ')');
ok(Math.round(A.troops) === 40000, 'attack used 20% of remaining (' + Math.round(A.troops) + ')');
A.troops = 100000; const bT2 = B.troops;
g.applyIntent(1, { t: 'attack', tile: bt, ratio: 0.2 });
ok(Math.round(B.troops - bT2) <= 0, 'penalty only once');
// betrayal window expires
g.applyIntent(1, { t: 'ally', target: 2 }); const r2 = g.requests.find((r) => r.kind === 'ally'); g.applyIntent(2, { t: 'answer', req: r2.id, accept: true });
g.applyIntent(1, { t: 'unally', target: 2 }); for (let i = 0; i < 310; i++) g.step();
A.troops = 100000; const bT3 = B.troops; g.applyIntent(1, { t: 'attack', tile: B.border[0], ratio: 0.2 });
ok(B.troops <= bT3 + 1, 'no penalty after 30s');
// upgrades
A.gold = 5e6; const t = A.border[0];
let built = false; for (const tt of [...A.border]) { if (!g.canBuild(A, 'city', tt)) { g.applyIntent(1, { t: 'build', kind: 'city', tile: tt }); built = tt; break; } }
const c1 = g.costFor(A, 'city'); const mt = g.maxTroops(A);
g.applyIntent(1, { t: 'upgrade', tile: built });
ok(g.structs.get(built).level === 2 && A.lv.city === 2, 'city upgraded to level 2');
ok(Math.round(g.maxTroops(A) - mt) === 250000, 'upgrade adds 250K max troops');
ok(g.costFor(A, 'city') > c1, 'next cost scales with levels');

// railways: a factory links nearby cities on the same landmass; trains pay 20K (+10K per factory level)
{
  const g2 = new Game(map, { seed: 3, humans: [{ name: "R" }], nations: 3, difficulty: 'medium', duration: 20, spawnSeconds: 1 });
  const cx = 520, cy = 150;
  g2.applyIntent(1, { t: 'spawn', tile: cy * g2.w + cx });
  for (let i = 0; i < 20; i++) g2.step();
  for (let y = cy - 20; y <= cy + 20; y++) for (let x = cx - 30; x <= cx + 30; x++) { const t = y * g2.w + x; if (g2.type[t] && g2.owner[t] !== 1) g2.conquer(t, 1); }
  const R = g2.players[1];
  R.gold = 1e7;
  const spots = [];
  for (let x = cx - 25; x <= cx + 29; x += 2) { const t = cy * g2.w + x; if (g2.owner[t] === 1) spots.push(t); }
  const fac = spots.find((t) => !g2.canBuild(R, 'factory', t));
  g2.applyIntent(1, { t: 'build', kind: 'factory', tile: fac });
  const city = spots.slice().reverse().find((t) => Math.abs(t - fac) >= 12 && Math.abs(t - fac) <= 34 && !g2.canBuild(R, 'city', t));
  g2.applyIntent(1, { t: 'build', kind: 'city', tile: city });
  g2.step();
  ok(g2.structs.get(fac)?.type === 'factory' && g2.structs.get(city)?.type === 'city', 'factory and city built');
  ok((g2.rails.get(1) || []).length === 1 && g2.rails.get(1)[0].path.length > 5, 'rail line formed');
  ok(g2.rails.get(1)[0].path.every((t) => g2.owner[t] === 1), 'rail runs over own land');
  const pays = [];
  const pushFx = g2.fx.push.bind(g2.fx);
  g2.fx.push = (f) => { if (f.kind === 'gold') pays.push(f.amount); return pushFx(f); };
  for (let i = 0; i < 400 && !pays.length; i++) g2.step();
  ok(pays[0] === 20000, 'train delivered 20K gold (' + pays[0] + ')');
  g2.applyIntent(1, { t: 'upgrade', tile: fac }); g2.applyIntent(1, { t: 'upgrade', tile: fac });
  pays.length = 0;
  for (let i = 0; i < 400 && !pays.length; i++) g2.step();
  ok(pays[0] === 40000, 'level-3 factory train pays 40K (' + pays[0] + ')');
  // a second factory chains a further city into the same network
  const fac2 = spots.find((t) => Math.abs(t - city) <= 30 && Math.abs(t - city) >= 8 && Math.abs(t - fac) > 30 && !g2.canBuild(R, 'factory', t));
  if (fac2 !== undefined) {
    g2.applyIntent(1, { t: 'build', kind: 'factory', tile: fac2 }); g2.step();
    ok(g2.railNetwork(1, fac).stations.length >= 2, 'factories chain into one network (' + g2.railNetwork(1, fac).stations.length + ' stations)');
  }
  // destroying the city removes its line
  g2.destroyStruct(g2.structs.get(city)); g2.step();
  ok(!(g2.rails.get(1) || []).some((e) => e.a === city || e.b === city), 'line removed with its station');
}
// ---- air defense: radius grows per level; level N stops N missiles per 15 s window
{
  const g3 = new Game(map, { seed: 5, humans: [{ name: 'A' }, { name: 'B' }], nations: 3, difficulty: 'easy', duration: 20, spawnSeconds: 1 });
  g3.applyIntent(1, { t: 'spawn', tile: 150 * g3.w + 520 }); g3.applyIntent(2, { t: 'spawn', tile: 150 * g3.w + 532 });
  for (let i = 0; i < 20; i++) g3.step();
  const A3 = g3.players[1], B3 = g3.players[2], w = g3.w;
  A3.gold = B3.gold = 1e9;
  const siloT = A3.border.find((t) => !g3.canBuild(A3, 'silo', t)) ?? [...Array(g3.n).keys()].find((t) => g3.owner[t] === 1 && !g3.canBuild(A3, 'silo', t));
  const samT = [...Array(g3.n).keys()].find((t) => g3.owner[t] === 2 && !g3.canBuild(B3, 'sam', t));
  ok(g3.build(A3, 'silo', siloT) && g3.build(B3, 'sam', samT), 'silo and SAM built');
  const sam = g3.structs.get(samT), sx = samT % w, sy = (samT / w) | 0;
  const fire = (dist) => {
    for (const s of A3.s.silo) { s.cooldown = 0; s.shots = 0; }
    A3.gold = 1e9;
    ok(g3.launchNuke(A3, 'atom', sy * w + sx + dist) || g3.launchNuke(A3, 'atom', (sy + dist) * w + sx), 'missile launched at distance ' + dist);
    const m = g3.units[g3.units.length - 1];
    g3.units = g3.units.filter((u) => u.type !== 'missile'); // keep the test sites intact
    return m.intercept >= 0;
  };
  ok(g3.samRadius(sam) === 22, 'level 1 radius 22 (about the UK)');
  ok(fire(10), 'L1 intercepts the 1st missile');
  ok(!fire(10), 'L1 has no second shot within 15s');
  for (let i = 0; i < 149; i++) g3.step();
  ok(!fire(10), 'still reloading just before 15s');
  g3.step();
  ok(fire(10), 'reloaded after 15s');
  ok(!fire(30), 'L1 out of range at 30');
  for (let i = 0; i < 150; i++) g3.step();
  B3.gold = 1e9; ok(g3.upgrade(B3, samT), 'SAM upgraded to level 2');
  ok(g3.samRadius(sam) === 27, 'level 2 radius 27');
  ok(fire(10) && fire(10), 'L2 intercepts 2 missiles');
  ok(!fire(10), 'L2 third missile gets through');
  B3.gold = 1e9; g3.upgrade(B3, samT);
  ok(fire(10), 'upgrade to L3 adds a shot in the same window');
  for (let i = 0; i < 150; i++) g3.step();
  ok(g3.samRadius(sam) === 32 && fire(30), 'L3 reaches 30');
}
// ---- missile launchers: range grows per level; level N fires N missiles per 15 s window
{
  const g4 = new Game(map, { seed: 9, humans: [{ name: 'A' }, { name: 'B' }], nations: 3, difficulty: 'easy', duration: 20, spawnSeconds: 1 });
  g4.applyIntent(1, { t: 'spawn', tile: 150 * g4.w + 520 }); g4.applyIntent(2, { t: 'spawn', tile: 150 * g4.w + 532 });
  for (let i = 0; i < 20; i++) g4.step();
  const A4 = g4.players[1], w = g4.w;
  A4.gold = 1e10;
  const siloT = [...Array(g4.n).keys()].find((t) => g4.owner[t] === 1 && !g4.canBuild(A4, 'silo', t));
  ok(g4.build(A4, 'silo', siloT), 'launcher built');
  const silo = g4.structs.get(siloT), sx = siloT % w, sy = (siloT / w) | 0;
  const at = (dist) => (dist <= sy ? (sy - dist) * w + sx : (sy + dist) * w + sx);
  const fire = (dist) => {
    A4.gold = 1e10;
    const n = g4.units.length, okL = g4.launchNuke(A4, 'atom', at(dist));
    g4.units = g4.units.filter((u) => u.type !== 'missile');
    return okL && n >= 0;
  };
  ok(g4.siloRange(silo) === 180, 'level 1 range 180');
  ok(g4.launcherFor(A4, at(200)).why === 'range' && !fire(200), 'L1 cannot reach 200');
  ok(fire(100), 'L1 fires 1st missile');
  ok(!fire(100) && g4.launcherFor(A4, at(100)).why === 'reload', 'L1 has no second launch within 15s');
  for (let i = 0; i < 149; i++) g4.step();
  ok(!fire(100), 'still reloading just before 15s');
  g4.step();
  ok(fire(100), 'reloaded after 15s');
  for (let i = 0; i < 150; i++) g4.step();
  A4.gold = 1e10; ok(g4.upgrade(A4, siloT), 'launcher upgraded to level 2');
  ok(g4.siloRange(silo) === 210 && fire(200), 'L2 range 210 reaches 200');
  ok(fire(100), 'L2 fires a 2nd missile in the window');
  ok(!fire(100), 'L2 third launch waits for reload');
  A4.gold = 1e10; g4.upgrade(A4, siloT);
  ok(fire(100), 'upgrade to L3 adds a launch in the same window');
}
// ---- ports ship to other ports, including the same nation's own ports (paid once)
{
  const g5 = new Game(map, { seed: 11, humans: [{ name: 'A' }, { name: 'B' }], nations: 0, difficulty: 'easy', duration: 20, spawnSeconds: 1 });
  const w = g5.w, main = g5.mainSea;
  const onMain = (t) => g5.coastal[t] && g5.type[t] && g5.seasOf(t).includes(main);
  const a = [...Array(g5.n).keys()].find((t) => onMain(t) && (t % w) > 400 && (t % w) < 600 && ((t / w) | 0) > 120);
  const b = [...Array(g5.n).keys()].find((t) => onMain(t) && Math.abs((t % w) - (a % w)) + Math.abs(((t / w) | 0) - ((a / w) | 0)) > 40 && Math.abs((t % w) - (a % w)) < 80 && Math.abs(((t / w) | 0) - ((a / w) | 0)) < 80);
  g5.applyIntent(1, { t: 'spawn', tile: a });
  g5.applyIntent(2, { t: 'spawn', tile: [...Array(g5.n).keys()].find((t) => g5.type[t] && (t % w) > 800 && ((t / w) | 0) > 150) }); // far away, no ports
  for (let i = 0; i < 15; i++) g5.step();
  const P = g5.players[1];
  g5.conquer(a, 1); g5.conquer(b, 1);
  P.gold = 1e9;
  ok(g5.build(P, 'port', a) && g5.build(P, 'port', b), 'two ports on the same sea');
  let ship = null;
  for (let i = 0; i < 700 && !ship; i++) { g5.step(); ship = g5.units.find((u) => u.type === 'trade'); }
  ok(ship && ship.owner === 1 && ship.dest === 1 && (ship.destTile === a || ship.destTile === b), 'a port sends a trade ship to its own other port');
  if (ship) {
    let prev = P.gold, inc = 0, paid = -1;
    for (let i = 0; i < 2000 && !ship.dead; i++) {
      g5.units = g5.units.filter((u) => u.type !== 'trade' || u === ship); // follow this one ship
      prev = P.gold; g5.step();
      if (!ship.dead) inc = P.gold - prev; else paid = P.gold - prev - inc;
    }
    const expect = 4000 + ship.path.length * 70;
    ok(Math.abs(paid - expect) < 1, `domestic trade pays once (${Math.round(paid)} vs ${expect})`);
  }
}
// ---- account unlocks: reinforcements, Scattershot, Antimatter Bomb
{
  const mk = (perksA) => {
    const gx = new Game(map, { seed: 21, humans: [{ name: 'A', perks: perksA }, { name: 'B' }, { name: 'C' }], nations: 6, difficulty: 'easy', duration: 20, spawnSeconds: 1 });
    gx.applyIntent(1, { t: 'spawn', tile: 150 * gx.w + 520 }); gx.applyIntent(2, { t: 'spawn', tile: 150 * gx.w + 560 }); gx.applyIntent(3, { t: 'spawn', tile: 180 * gx.w + 600 });
    for (let i = 0; i < 20; i++) gx.step();
    return gx;
  };
  const g6 = mk([]);
  const P = g6.players[1];
  P.gold = 5e7;
  ok(g6.reinforceState(P) && !g6.reinforce(P), 'reinforcements locked without the unlock');
  ok(g6.players.slice(4).every((q) => !q || g6.hasPerk(q, 'reinforce')), 'bots keep reinforcements');
  const g7 = mk(['reinforce', 'scatter', 'antimatter']);
  const Q = g7.players[1];
  Q.gold = 1500000; Q.troops = 1000;
  ok(g7.reinforce(Q) && Q.gold === 500000, 'reinforcements cost 1M with the unlock');
  // Scattershot: five missiles, one hydrogen and four atoms 30 tiles around it
  const w = g7.w, tgt = 150 * w + 560;
  Q.gold = 1e9;
  let siloT = Q.border.find((t) => !g7.canBuild(Q, 'silo', t));
  ok(g7.build(Q, 'silo', siloT), 'launcher built');
  ok(!g6.launchNuke(P, 'scatter', tgt), 'Scattershot needs the unlock');
  const before = Q.gold;
  ok(g7.launchNuke(Q, 'scatter', tgt), 'Scattershot launched');
  const ms = g7.units.filter((u) => u.type === 'missile');
  ok(ms.length === 5 && ms.filter((m) => m.kind === 'hydrogen').length === 1 && ms.filter((m) => m.kind === 'atom').length === 4, 'one hydrogen + four atoms');
  ok(ms.filter((m) => m.kind === 'atom').every((m) => Math.hypot((m.to % w) - (tgt % w), ((m.to / w) | 0) - ((tgt / w) | 0)) === 30), 'atoms land 30 tiles from the centre');
  ok(before - Q.gold === 10000000, 'Scattershot costs 10M');
  // Antimatter: wipes the two biggest nations that aren't you or an ally; 75M; once per game
  g7.applyIntent(1, { t: 'ally', target: 3 }); const rq = g7.requests.find((r) => r.kind === 'ally' && r.to === 3);
  g7.applyIntent(3, { t: 'answer', req: rq.id, accept: true });
  ok(g7.allied(1, 3), 'A allied with C');
  // make C the biggest nation of all, so it would be a target if it weren't an ally
  for (let t = 0, n = 0; t < g7.n && n < 4000; t++) if (g7.owner[t] === 0 && g7.type[t]) { g7.conquer(t, 3); n++; }
  Q.gold = 75e6 - 1; ok(g7.antimatterState(Q) === 'Not enough gold', 'antimatter needs 75M');
  Q.gold = 8e7;
  const others = g7.players.filter((q) => q && q.alive && q.id !== 1 && q.id !== 3).sort((a, b) => b.tiles - a.tiles || a.id - b.id);
  const expect = others.slice(0, 2).map((q) => q.id), aliveBefore = g7.players.filter((q) => q && q.alive).length;
  ok(g7.antimatterTargets(Q).join() === expect.join(), 'targets are the two biggest non-allies (' + expect.join() + ')');
  const mine = Q.tiles, cTiles = g7.players[3].tiles;
  ok(g7.antimatter(Q) && Q.gold === 5e6, 'antimatter detonated for 75M');
  ok(expect.every((id) => !g7.players[id].alive), 'both targets wiped');
  ok(g7.players.filter((q) => q && q.alive).length === aliveBefore - 2, 'only two nations were wiped');
  ok(Q.tiles === mine && g7.players[3].tiles === cTiles, 'A and its ally C keep their land');
  ok(g7.owner.every((o) => !expect.includes(o)), 'the targets\' land is unclaimed');
  Q.gold = 1e8; ok(!g7.antimatter(Q) && g7.antimatterState(Q) === 'Already used this game', 'antimatter once per game');
  ok(!mk([]).antimatter(mk([]).players[1]), 'antimatter needs the unlock');
}
if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
console.log('all rules OK');
