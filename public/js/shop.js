// Account shop: what flags unlock. Shared by the server (prices it charges) and the
// client (what it shows). Flags are earned by winning; an unlock is permanent, and
// items that are used in a match still cost gold every game.
export const WIN_FLAGS = 10000;

export const PERKS = {
  reinforce: {
    name: 'Reinforcements', flags: 20000, gold: 1000000,
    desc: 'Pay 1M gold in a match for +20% of your max troops, every 30s.',
  },
  scatter: {
    name: 'Scattershot', flags: 40000, gold: 10000000,
    desc: 'One Hydrogen Bomb with four Atom Bombs landing around it. 10M gold per launch.',
  },
  antimatter: {
    name: 'Antimatter Bomb', flags: 100000, gold: 75000000,
    desc: 'Wipes the two biggest nations off the map (never you or your allies). 75M gold, once per game.',
  },
  image: {
    name: 'Custom Image', flags: 100000, gold: 0,
    desc: 'Upload a picture that flies over your nation on the map.',
  },
};

// nation colours you can buy; the default is the classic red
export const COLORS = {
  red:     { name: 'Red',      rgb: [232, 58, 48],   flags: 0 },
  gold:    { name: 'Gold',     rgb: [246, 186, 32],  flags: 10000 },
  orange:  { name: 'Orange',   rgb: [247, 125, 22],  flags: 10000 },
  pink:    { name: 'Pink',     rgb: [240, 92, 170],  flags: 10000 },
  purple:  { name: 'Purple',   rgb: [140, 70, 214],  flags: 10000 },
  blue:    { name: 'Royal Blue', rgb: [44, 92, 232], flags: 10000 },
  cyan:    { name: 'Cyan',     rgb: [26, 196, 224],  flags: 10000 },
  emerald: { name: 'Emerald',  rgb: [22, 170, 92],   flags: 10000 },
  black:   { name: 'Midnight', rgb: [40, 40, 52],    flags: 10000 },
  white:   { name: 'Snow',     rgb: [236, 238, 244], flags: 10000 },
};

export const IMAGE_MAX = 24000; // bytes of data URL (a 64x64 picture)
