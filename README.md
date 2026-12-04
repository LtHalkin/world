# Terra Conquest

A real-time world-conquest strategy game for the browser. Expand across a map of the Earth,
build cities, factories, ports, defense towers, air defense and missile launchers, sail
battleships and invasion fleets, and outlast up to 140 bot nations — alone or with friends.

**Live:** https://terrawar.pages.dev (also https://terra-conquest.cianop101.workers.dev)

## Features
- Singleplayer against nations on 4 difficulty levels (Easy / Medium / Hard / Insane)
- Multiplayer (2+ players): public quick match or private rooms with invite links
- One world map built from Natural Earth country data with terrain (plains, highlands, mountains)
- Buildings: City, Factory, Port, Defense Tower, Air Defense (SAM), Missile Launcher
- Upgrades: click one of your buildings to raise it a level (up to 10); an upgrade costs the
  same as building another one of that type
- Railways: a factory lays track to your cities, ports and factories nearby on the same
  landmass, and factories chain into one network. Trains pay 20K gold per trip, +10K per
  factory upgrade; an enemy who cuts the line stops the train
- Alliances: right-click (long-press on touch) a nation to request one. Allies can't attack
  each other and can ask for 10% of each other's gold. Break an alliance and attack within
  30 seconds, and half your troops desert to the betrayed nation
- Live chat in multiplayer lobbies and games
- Units: transport boats, trade ships, battleships, Atom and Hydrogen bombs
- Reinforcements: pay 100K gold for +20% of your max troops, every 30 seconds
- Win by holding 80% of the land, or the most land when time runs out

## How it works
- `public/js/engine/` — deterministic simulation (same code on every client)
- `src/worker.js` — Cloudflare Worker + Durable Object. Multiplayer is lockstep: the room
  only relays player intents as numbered turns (10/s); every client runs the simulation.
- `scripts/build-map.mjs` — rasterises the world map into `public/map.bin`
- `scripts/gen-assets.mjs` — bundles `public/` into the worker (`src/assets.gen.js`)
- `pages/` — the `terrawar.pages.dev` Pages project; its `_worker.js` forwards every request
  to the `terra-conquest` worker through a service binding, so only the worker needs deploying

## Develop
```bash
npm install
npm run dev      # local server on http://localhost:8787
npm test         # headless bot-only simulation + determinism check
node scripts/rules-test.mjs   # alliances, betrayal, upgrades and railways
npm run deploy   # deploy to Cloudflare
```
