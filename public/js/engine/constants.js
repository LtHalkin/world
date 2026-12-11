// Shared game constants. The simulation is deterministic (lockstep multiplayer):
// only + - * / Math.sqrt Math.floor and the seeded RNG may be used inside the engine.

export const TICK_MS = 100;            // one simulation tick
export const TICKS_PER_SEC = 1000 / TICK_MS;
export const WIN_SHARE = 0.8;          // share of land needed to win outright

export const T_WATER = 0, T_PLAINS = 1, T_HIGHLAND = 2, T_MOUNTAIN = 3;
export const TERRAIN_COST = [0, 1, 1.45, 2.1];

export const DIFFICULTY = {
  easy:   { name: 'Easy',   growth: 0.8,  think: 22, ratio: 0.2,  ready: 0.65, advantage: 2.2, builds: ['city', 'factory', 'defense'], boats: false, nukes: [], warships: false, buildChance: 0.25 },
  medium: { name: 'Medium', growth: 1.0,  think: 12, ratio: 0.3,  ready: 0.5,  advantage: 1.5, builds: ['city', 'factory', 'port', 'defense'], boats: true, nukes: [], warships: false, buildChance: 0.5 },
  hard:   { name: 'Hard',   growth: 1.15, think: 7,  ratio: 0.4,  ready: 0.42, advantage: 1.15, builds: ['city', 'factory', 'port', 'defense', 'sam', 'silo'], boats: true, nukes: ['atom'], warships: true, buildChance: 0.75 },
  insane: { name: 'Insane', growth: 1.4,  think: 4,  ratio: 0.5,  ready: 0.35, advantage: 0.95, builds: ['city', 'factory', 'port', 'defense', 'sam', 'silo'], boats: true, nukes: ['atom', 'hydrogen'], warships: true, buildChance: 1 },
};

// Buildings. cost(n) where n = how many of that type the player already owns.
export const BUILDINGS = {
  city:     { name: 'City',          key: '1', base: 125000, max: 1000000, desc: '+250K max troops' },
  factory:  { name: 'Factory',       key: '2', base: 125000, max: 1000000, desc: '+2K gold/s · railway links nearby cities & ports' },
  port:     { name: 'Port',          key: '3', base: 125000, max: 1000000, desc: 'Sends trade ships to other ports, yours too. Builds battleships. Coast only' },
  defense:  { name: 'Defense Tower', key: '4', base: 50000,  max: 250000,  desc: 'Triples defence nearby' },
  sam:      { name: 'Air Defense',   key: '5', base: 1500000, max: 3000000, desc: 'Shoots down missiles nearby · +1 per 15s and more range each level' },
  silo:     { name: 'Missile Launcher', key: '6', base: 1000000, max: 1000000, desc: 'Launches missiles in range · +1 per 15s and more range each level' },
};
export const UNITS_BUY = {
  battleship: { name: 'Battleship', key: '7', base: 250000, max: 1000000, desc: 'Click water near your port' },
  atom:       { name: 'Atom Bomb',  key: '8', base: 750000, max: 750000,  desc: 'Blast radius 12' },
  hydrogen:   { name: 'Hydrogen Bomb', key: '9', base: 5000000, max: 5000000, desc: 'Blast radius 28' },
  // account unlocks (bought with flags), paid for in gold every time they are used
  scatter:    { name: 'Scattershot', key: '0', base: 10000000, max: 10000000, desc: 'A Hydrogen Bomb with four Atom Bombs around it', perk: true },
  antimatter: { name: 'Antimatter Bomb', key: '-', base: 75000000, max: 75000000, desc: 'Wipes the two biggest nations off the map (never you or your allies). Once per game', perk: true },
};
export const SCATTER_RING = 30;         // tiles from the centre to each Atom Bomb
export function buildCost(type, n) {
  const d = BUILDINGS[type] || UNITS_BUY[type];
  if (!d) return Infinity;
  return Math.min(d.max, d.base * (n + 1));
}

export const CITY_TROOPS = 250000;
export const FACTORY_GOLD = 200;       // per tick
export const PORT_GOLD = 60;           // per tick
export const DEFENSE_RADIUS = 14;
export const DEFENSE_MULT = 3;
// Air defense: level 1 covers about the UK or Madagascar; every level adds range.
// A level-N site can shoot down N missiles in each 15-second window.
export const SAM_RADIUS = 22;
export const SAM_RADIUS_LEVEL = 5;
export const SAM_RELOAD = 150;          // ticks (15 s)
// Missile launchers upgrade like air defense: a level-N launcher fires N missiles in
// each 15-second window, and every level extends how far its missiles reach.
export const SILO_RANGE = 180;          // tiles at level 1 (about the width of Europe)
export const SILO_RANGE_LEVEL = 30;
export const SILO_RELOAD = 150;         // ticks (15 s)
export const STRUCT_SPACING = 4;       // min distance between structures

export const NUKES = {
  atom: { radius: 12, inner: 8, troopKill: 0.35 },
  hydrogen: { radius: 28, inner: 20, troopKill: 0.6 },
};

export const BOAT_SPEED = 2;           // tiles per tick
export const MAX_BOATS = 3;
export const SHIP_SPEED = 1;
export const TRADE_INTERVAL = 260;
export const BATTLESHIP = { hp: 1000, range: 22, damage: 250, cooldown: 14, patrol: 35 };

// Reinforcements (an account unlock): pay gold for an instant troop boost (20% of max troops), every 30s
export const REINFORCE_COST = 1000000;
export const REINFORCE_SHARE = 0.2;
export const REINFORCE_COOLDOWN = 300;   // ticks
export const REINFORCE_CAP = 1.25;       // troops can exceed max by up to 25% this way

// Building upgrades: each level costs the same as another building of that type
export const MAX_LEVEL = 10;

// Alliances
export const ALLY_REQUEST_TICKS = 200;    // a request expires after 20s
export const GOLD_REQUEST_SHARE = 0.1;    // allies can ask for 10% of each other's gold
export const GOLD_REQUEST_COOLDOWN = 600; // once per 60s per ally
export const BETRAYAL_TICKS = 300;        // attacking within 30s of breaking an alliance...
export const BETRAYAL_LOSS = 0.5;         // ...hands 50% of your troops to the victim
export const PEACE_MAX = 50;              // a peace deal can transfer up to 50% of gold / troops
export const PEACE_COOLDOWN = 150;        // proposing peace to the same enemy again: 15s
export const WAR_CALL_COOLDOWN = 300;     // calling allies to war again: 30s
export const WAR_DELAY = 100;             // declaring war on an ally: fighting starts 10s later, no betrayal

// Railways: a factory links every city, port and factory of yours within RAIL_RADIUS
// on the same landmass. Factories chain together, so one network can span a continent.
// Each factory sends a train every TRAIN_INTERVAL ticks; on arrival it pays
// TRAIN_GOLD + TRAIN_GOLD_LEVEL per factory upgrade.
export const RAIL_RADIUS = 40;
export const RAIL_RADIUS_LEVEL = 3;      // extra reach per factory level
export const TRAIN_INTERVAL = 150;       // 15s
export const TRAIN_SPEED = 1.2;          // tiles per tick
export const TRAIN_GOLD = 20000;
export const TRAIN_GOLD_LEVEL = 10000;
export const MAX_TRAINS = 24;            // per player

export const SPAWN_RADIUS = 4;
export const START_TROOPS = 15000;
export const START_GOLD = 0;
