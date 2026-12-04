// Rule checks: alliances, gold requests, betrayal, upgrades and railways.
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
if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
console.log('all rules OK');
