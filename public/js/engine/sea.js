// A* over water: 8 directions, integer step costs (5 straight / 7 diagonal) and a
// heuristic that is the larger of the octile distance and a landmark bound on the
// world ocean. Everything is integer, so every client finds exactly the same route.
//
// A search can run to completion at once (run(Infinity)) or a slice at a time
// (run(budget) once per tick), which keeps long routes from causing frame spikes.
import { Heap } from './util.js';

const K = 65536; // heap key = f * K - g: ties go to the node furthest along

export class SeaSearch {
  // shared: borrow the game's scratch buffers (only for searches that finish at once)
  constructor(game, shared) {
    this.g = game;
    if (shared) { this.M = game.mark; this.P = game.parent; this.G = game.gScore; this.H = game.heap; }
    else { const n = game.n; this.M = new Uint32Array(n); this.P = new Int32Array(n); this.G = new Int32Array(n); this.H = new Heap(4096); this.st = 0; }
    this.shared = !!shared;
    this.active = false;
    this.result = null;
  }

  begin(starts, isGoal, gx, gy, maxNodes = 200000) {
    const g = this.g, w = g.w, T = g.type;
    this.st = this.shared ? ++g.stamp : this.st + 1;
    this.isGoal = isGoal; this.gx = gx; this.gy = gy; this.left = maxNodes;
    const goal = gy * w + gx;
    this.LM = !T[goal] && g.seaId[goal] === g.mainSea ? g.seaLandmarks() : null;
    this.lg = this.LM ? this.LM.map((D) => D[goal]) : null;
    this.H.size = 0;
    this.active = true;
    this.result = null;
    const M = this.M, G = this.G, P = this.P, st = this.st;
    for (const s of starts) { if (T[s] || M[s] === st) continue; M[s] = st; G[s] = 0; P[s] = -1; this.H.push(this.h(s) * K, s); }
    return this;
  }

  h(c) {
    const w = this.g.w, dx = Math.abs((c % w) - this.gx), dy = Math.abs(((c / w) | 0) - this.gy);
    let best = dx > dy ? 5 * dx + 2 * dy : 5 * dy + 2 * dx;
    const LM = this.LM;
    if (LM) for (let k = 0, lg = this.lg; k < LM.length; k++) { const d = LM[k][c] - lg[k], a = d < 0 ? -d : d; if (a > best) best = a; }
    return best;
  }

  // expand up to `budget` nodes; returns true once finished (this.result = path or null).
  // this.spent says how many nodes this call used.
  run(budget) {
    this.spent = 0;
    if (!this.active) return true;
    const g = this.g, w = g.w, h = g.h, T = g.type, M = this.M, P = this.P, G = this.G, H = this.H, st = this.st, isGoal = this.isGoal;
    while (H.size && this.left > 0 && budget > 0) {
      const key = H.peekKey(), c = H.pop(), gc = G[c];
      if (key > (gc + this.h(c)) * K - gc) continue; // stale entry
      if (isGoal(c)) {
        const path = [];
        for (let k = c; k !== -1; k = P[k]) path.push(k);
        this.result = path.reverse();
        this.active = false;
        return true;
      }
      this.left--; budget--; this.spent++;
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
          if (diag && T[y * w + xx] && T[yy * w + x]) continue; // no squeezing between diagonal land
          const ng = gc + (diag ? 7 : 5);
          if (M[j] === st && G[j] <= ng) continue;
          M[j] = st; G[j] = ng; P[j] = c; H.push((ng + this.h(j)) * K - ng, j);
        }
      }
    }
    if (H.size && this.left > 0) return false; // budget used up: continue next tick
    this.active = false;
    this.result = null;
    return true;
  }
}
