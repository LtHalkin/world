# Terra Conquest

A real-time world-conquest strategy game for the browser. Expand across a map of the Earth,
build cities, factories, ports, defense towers, air defense and missile launchers, sail
battleships and invasion fleets, and outlast up to 140 bot nations — alone or with friends.

**Live:** https://terra-conquest.cianop101.workers.dev

## Features
- Singleplayer against nations on 4 difficulty levels (Easy / Medium / Hard / Insane)
- Multiplayer (2+ players): public quick match or private rooms with invite links
- One world map built from Natural Earth country data with terrain (plains, highlands, mountains)
- Buildings: City, Factory, Port, Defense Tower, Air Defense (SAM), Missile Launcher
- Units: transport boats, trade ships, battleships, Atom and Hydrogen bombs
- Reinforcements: pay 100K gold for +20% of your max troops, every 30 seconds
- Win by holding 80% of the land, or the most land when time runs out

## How it works
- `public/js/engine/` — deterministic simulation (same code on every client)
- `src/worker.js` — Cloudflare Worker + Durable Object. Multiplayer is lockstep: the room
  only relays player intents as numbered turns (10/s); every client runs the simulation.
- `scripts/build-map.mjs` — rasterises the world map into `public/map.bin`

## Develop
```bash
npm install
npm run dev      # local server on http://localhost:8787
npm test         # headless bot-only simulation + determinism check
npm run deploy   # deploy to Cloudflare
```
