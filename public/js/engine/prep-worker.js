// Computes the ocean-route landmarks for a map in the background, so loading the
// game doesn't block on it. See Game.prepareMap / seaLandmarks.
import { Game } from './game.js';

self.onmessage = (e) => {
  const L = Game.prepareMap(e.data);
  self.postMessage(L, L.map((a) => a.buffer));
};
