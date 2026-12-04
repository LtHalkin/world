// Headless simulation test: runs a full bot-only game and checks determinism.
import fs from 'node:fs';
import { Game } from '../public/js/engine/game.js';

const meta = JSON.parse(fs.readFileSync('public/map.json', 'utf8'));
const terrain = new Uint8Array(fs.readFileSync('public/map.bin'));
const map = { ...meta, terrain };
const diff = process.argv[2] || 'hard';
const ticks = +(process.argv[3] || 6000);

function run(seed) {
  const g = new Game(map, { seed, humans: [{ name: 'Tester' }], nations: 60, difficulty: diff, duration: 20 });
  const t0 = performance.now();
  let worst = 0;
  for (let i = 0; i < ticks && !g.over; i++) {
    if (i === 5) g.applyIntent(1, { t: 'spawn', tile: 200 * g.w + 520 });
    const a = performance.now();
    g.step();
    worst = Math.max(worst, performance.now() - a);
    if (i % 1000 === 0) {
      const r = g.ranking().slice(0, 3).map((p) => `${p.name}:${(p.tiles / g.landTotal * 100).toFixed(1)}% ${Math.round(p.troops / 1000)}k g${Math.round(p.gold / 1000)}k s${Object.values(p.s).reduce((a, b) => a + b.length, 0)}`);
      console.log(i, 'alive', g.ranking().length, 'units', g.units.length, 'attacks', g.attacks.length, r.join(' | '));
    }
  }
  const ms = performance.now() - t0;
  console.log(`seed ${seed}: ${g.tick} ticks in ${ms.toFixed(0)}ms (${(ms / g.tick).toFixed(2)}ms/tick, worst ${worst.toFixed(1)}ms) over=${g.over} winner=${g.winner && g.players[g.winner].name}`);
  console.log(g.events.filter((e) => e.kind !== 'elim').slice(-8).map((e) => e.text).join('\n'));
  return g.hash();
}
const h1 = run(12345);
const h2 = run(12345);
console.log('deterministic:', h1 === h2, h1, h2);
if (h1 !== h2) process.exit(1);
