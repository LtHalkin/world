// App controller: menus, lobby, game loop, input and HUD.
import { Game } from './engine/game.js';
import { TICK_MS, BUILDINGS, UNITS_BUY, NUKES, SAM_RADIUS, WIN_SHARE, REINFORCE_COST, REINFORCE_COOLDOWN } from './engine/constants.js';
import { Renderer, fmt, css } from './render.js';
import { NetClient } from './net.js';
import { iconDataURL } from './icons.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);
const canvas = $('game');
const renderer = new Renderer(canvas);

const state = {
  map: null,
  game: null,
  me: 0,
  mode: 'menu',          // menu | lobby | game
  net: null,
  local: false,
  turns: [],             // queued [n, intents] for multiplayer
  received: 0,
  pending: [],           // local intents for next tick
  acc: 0,
  speed: 1,
  ratio: 0.25,
  build: null,           // selected build item
  hoverTile: -1,
  mouse: { x: 0, y: 0 },
  selectedShip: null,
  feedSeen: 0,
  ended: false,
  spectating: false,
  cfg: null,
  lobby: null,
  hashes: new Map(),
};

// ------------------------------------------------------------------ loading
async function loadMap() {
  const [meta, bin] = await Promise.all([
    fetch('/map.json').then((r) => r.json()),
    fetch('/map.bin').then((r) => r.arrayBuffer()),
  ]);
  state.map = { ...meta, terrain: new Uint8Array(bin) };
  renderer.setMap(state.map);
}

// ------------------------------------------------------------------ menu
const nameInput = $('nameInput');
nameInput.value = localStorage.getItem('tc_name') || '';
const playerName = () => {
  const n = nameInput.value.trim().slice(0, 20) || 'Commander';
  localStorage.setItem('tc_name', n);
  return n;
};

function segValue(id) { return $(id).querySelector('.on')?.dataset.v; }
function setSeg(id, v) { for (const b of $(id).querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === String(v)); }
for (const seg of document.querySelectorAll('.seg')) {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || seg.classList.contains('locked')) return;
    setSeg(seg.id, b.dataset.v);
    if (seg.id.startsWith('mp')) sendSettings();
  });
}
for (const id of ['spDifficulty', 'spNations', 'spDuration']) {
  const v = localStorage.getItem('tc_' + id);
  if (v) setSeg(id, v);
  $(id).addEventListener('click', () => localStorage.setItem('tc_' + id, segValue(id)));
}
for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    $('tab-single').classList.toggle('hidden', tab.dataset.tab !== 'single');
    $('tab-multi').classList.toggle('hidden', tab.dataset.tab !== 'multi');
  });
}

function showScreen(name) {
  $('menu').classList.toggle('hidden', name !== 'menu');
  $('lobby').classList.toggle('hidden', name !== 'lobby');
  $('hud').classList.toggle('hidden', name !== 'game');
  $('modal').classList.add('hidden');
  state.mode = name;
}

$('playSingle').onclick = () => {
  const cfg = {
    seed: (Math.random() * 4294967295) >>> 0,
    humans: [{ name: playerName() }],
    nations: +segValue('spNations'),
    difficulty: segValue('spDifficulty'),
    duration: +segValue('spDuration'),
    spawnSeconds: 12,
  };
  state.local = true;
  startGame(cfg, 1);
};

$('quickPlay').onclick = async () => {
  const r = await fetch('/api/quick').then((x) => x.json());
  joinRoom(r.room);
};
$('createRoom').onclick = async () => {
  const r = await fetch('/api/new').then((x) => x.json());
  joinRoom(r.room);
};
$('joinRoom').onclick = () => {
  const code = $('codeInput').value.trim().toUpperCase();
  if (/^[A-Z0-9]{4,12}$/.test(code)) joinRoom(code);
};
$('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('joinRoom').click(); });
$('leaveLobby').onclick = () => leaveToMenu();
$('copyLink').onclick = () => {
  const url = `${location.origin}/?room=${state.lobby?.code}`;
  navigator.clipboard?.writeText(url);
  $('copyLink').textContent = 'Link copied!';
  setTimeout(() => ($('copyLink').textContent = 'Copy invite link'), 1500);
};
$('startRoom').onclick = () => state.net?.send({ t: 'start' });

function sendSettings() {
  if (!state.net || !state.lobby || state.lobby.you !== state.lobby.host) return;
  state.net.send({ t: 'settings', settings: { difficulty: segValue('mpDifficulty'), nations: +segValue('mpNations'), duration: +segValue('mpDuration') } });
}

// ------------------------------------------------------------------ multiplayer
function joinRoom(code) {
  if (state.net) state.net.close();
  state.local = false;
  state.turns = [];
  state.received = 0;
  state.lobby = { code, players: [], you: -1, host: -1 };
  $('lobbyCode').textContent = code;
  $('lobbyPlayers').innerHTML = '';
  $('lobbyInfo').textContent = 'Connecting…';
  showScreen('lobby');
  history.replaceState(null, '', code.startsWith('P') ? '/' : `/?room=${code}`);
  state.net = new NetClient(code, playerName(), {
    onLobby(m) {
      state.lobby = m;
      const ul = $('lobbyPlayers');
      ul.innerHTML = '';
      m.players.forEach((p, i) => {
        const li = document.createElement('li');
        li.textContent = p.name + (i === m.you ? ' (you)' : '');
        if (i === m.host) { const em = document.createElement('em'); em.textContent = m.public ? '' : 'HOST'; li.appendChild(em); }
        if (!p.online) li.style.opacity = 0.5;
        ul.appendChild(li);
      });
      setSeg('mpDifficulty', m.settings.difficulty);
      setSeg('mpNations', m.settings.nations);
      setSeg('mpDuration', m.settings.duration);
      const isHost = m.you === m.host && !m.public;
      for (const id of ['mpDifficulty', 'mpNations', 'mpDuration']) $(id).classList.toggle('locked', !isHost);
      $('startRoom').classList.toggle('hidden', !isHost);
      $('copyLink').classList.toggle('hidden', m.public);
      state.lobbyClockSkew = m.now - Date.now();
      updateLobbyInfo();
    },
    onStart(m) {
      if (state.game && state.cfg && state.cfg.seed === m.cfg.seed) return; // reconnect to the same game
      state.turns = [];
      state.received = 0;
      startGame(m.cfg, m.you);
    },
    onCatchup(m) {
      const byTurn = new Map(m.log.map(([n, i]) => [n, i]));
      for (let n = state.received + 1; n <= m.turn; n++) state.turns.push([n, byTurn.get(n) || []]);
      state.received = Math.max(state.received, m.turn);
    },
    onTurn(m) {
      if (m.n <= state.received) return;
      state.turns.push([m.n, m.i]);
      state.received = m.n;
    },
    onError(m) { alert(m.error); leaveToMenu(); },
    onNotice(m) { $('lobbyInfo').textContent = m.text; },
    onClosed(reason) {
      if (state.mode === 'game' && !state.ended) toast('Disconnected: ' + reason);
      if (state.mode === 'lobby') leaveToMenu();
    },
  });
}

function updateLobbyInfo() {
  const m = state.lobby;
  if (!m || state.mode !== 'lobby') return;
  const n = m.players.length;
  const online = m.players.filter((p) => p.online).length;
  const min = m.minPlayers || 2;
  if (m.public) {
    if (!m.startAt) $('lobbyInfo').textContent = `Public match · ${n}/16 · waiting for at least ${min} players…`;
    else {
      const left = Math.max(0, Math.ceil((m.startAt - (Date.now() + (state.lobbyClockSkew || 0))) / 1000));
      $('lobbyInfo').textContent = `Public match · ${n}/16 players · starts in ${left}s`;
    }
  } else if (online < min) {
    $('lobbyInfo').textContent = `${n} player${n === 1 ? '' : 's'} · invite at least ${min - online} more to start`;
  } else {
    $('lobbyInfo').textContent = `${n} players · ${m.you === m.host ? 'you are the host — start when ready' : 'waiting for the host to start'}`;
  }
  const sb = $('startRoom');
  sb.disabled = online < min;
  sb.textContent = online < min ? `Waiting for players (${online}/${min})` : 'Start game';
}
setInterval(updateLobbyInfo, 500);

function leaveToMenu() {
  if (state.net) { state.net.intent({ t: 'leave' }); state.net.close(); state.net = null; }
  state.game = null;
  state.ended = false;
  state.build = null;
  history.replaceState(null, '', '/');
  renderer.game = null;
  renderer.fitWorld();
  showScreen('menu');
}

// ------------------------------------------------------------------ game start
function startGame(cfg, me) {
  state.cfg = cfg;
  state.game = new Game(state.map, cfg);
  state.me = me;
  state.pending = [];
  state.acc = 0;
  state.speed = 1;
  state.ended = false;
  state.spectating = false;
  state.build = null;
  state.selectedShip = null;
  state.feedSeen = 0;
  state.spawnFocused = false;
  state.hashes = new Map();
  $('feed').innerHTML = '';
  $('btnSpeed').classList.toggle('hidden', !state.local);
  $('btnSpeed').querySelector('span').textContent = '1x';
  renderer.setGame(state.game, me);
  renderer.fitWorld();
  buildDock();
  showScreen('game');
  if (!localStorage.getItem('tc_helpSeen')) { $('help').classList.remove('hidden'); localStorage.setItem('tc_helpSeen', '1'); }
}

function sendIntent(it) {
  if (!state.game || state.ended && !state.spectating) return;
  if (state.local) state.pending.push([state.me, it]);
  else state.net?.intent(it);
}

// ------------------------------------------------------------------ main loop
let last = performance.now();
function frame(now) {
  const dt = Math.min(1000, now - last);
  last = now;
  const g = state.game;
  if (g) {
    if (state.local) {
      if (!g.over) {
        state.acc += dt * state.speed;
        let steps = 0;
        while (state.acc >= TICK_MS && steps < 8) {
          for (const [pid, it] of state.pending) g.applyIntent(pid, it);
          state.pending = [];
          g.step();
          state.acc -= TICK_MS;
          steps++;
        }
        if (steps >= 8) state.acc = 0;
      }
      renderer.tickSpan = TICK_MS / state.speed;
      renderer.alpha = g.over ? 1 : state.acc / TICK_MS;
    } else {
      // Lockstep with a small play-out buffer: turns run on a steady clock so
      // movement stays smooth even when network packets arrive unevenly.
      const behind = state.turns.length;
      const runTurn = () => {
        const [, intents] = state.turns.shift();
        for (const [pid, it] of intents) g.applyIntent(pid, it);
        g.step();
        if (g.tick % 50 === 0) { state.hashes.set(g.tick, g.hash()); if (state.hashes.size > 40) state.hashes.delete(state.hashes.keys().next().value); }
      };
      if (behind > 40) {
        // far behind (joining / tab was hidden): fast-forward
        const t0 = performance.now();
        while (state.turns.length > 2 && performance.now() - t0 < 40) runTurn();
        state.acc = 0;
      } else {
        const rate = behind > 6 ? 2 : behind > 3 ? 1.3 : behind > 1 ? 1.08 : 1;
        state.acc += dt * rate;
        let steps = 0;
        while (state.acc >= TICK_MS && state.turns.length && steps < 6) { runTurn(); state.acc -= TICK_MS; steps++; }
        if (!state.turns.length) state.acc = Math.min(state.acc, TICK_MS);
      }
      renderer.tickSpan = TICK_MS;
      renderer.alpha = state.acc / TICK_MS;
      $('loading').classList.toggle('hidden', state.turns.length < 100);
      if (state.turns.length >= 100) $('loadingTxt').textContent = `Catching up… ${state.turns.length} turns`;
    }
    updateHud();
  }
  renderer.draw(g ? { hoverTile: state.hoverTile, mode: state.build, valid: buildValid() } : null);
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ dock (build bar + ratios)
const ITEMS = [
  ...Object.entries(BUILDINGS).map(([k, v]) => ({ id: k, ...v })),
  ...Object.entries(UNITS_BUY).map(([k, v]) => ({ id: k, ...v })),
];
const RATIOS = [0.1, 0.25, 0.35, 0.5, 0.75, 1];

function buildDock() {
  const bar = $('buildBar');
  bar.innerHTML = '';
  for (const it of ITEMS) {
    const b = document.createElement('button');
    b.className = 'bitem';
    b.dataset.id = it.id;
    b.title = `${it.name} — ${it.desc}`;
    b.innerHTML = `<span class="key">${it.key}</span><span class="cnt"></span><img alt="" src="${iconDataURL(it.id, 64)}"><span class="cost"></span>`;
    b.onclick = () => selectBuild(it.id);
    bar.appendChild(b);
  }
  const r = $('ratios');
  r.innerHTML = '';
  for (const v of RATIOS) {
    const b = document.createElement('button');
    b.textContent = Math.round(v * 100) + '%';
    b.dataset.v = v;
    b.onclick = () => setRatio(v);
    r.appendChild(b);
  }
  setRatio(+(localStorage.getItem('tc_ratio') || 0.25));
}
function setRatio(v) {
  state.ratio = v;
  localStorage.setItem('tc_ratio', v);
  for (const b of $('ratios').children) b.classList.toggle('on', +b.dataset.v === v);
}
function selectBuild(id) {
  state.build = state.build === id ? null : id;
  state.selectedShip = null;
  renderer.selected = null;
  for (const b of $('buildBar').children) b.classList.toggle('sel', b.dataset.id === state.build);
  if (state.build) toast(`${ITEMS.find((i) => i.id === id).name}: ${ITEMS.find((i) => i.id === id).desc}`, false);
}

function myPlayer() { return state.game?.players[state.me]; }

function buildValid() {
  const g = state.game, p = myPlayer(), t = state.hoverTile;
  if (!g || !p || !state.build || t < 0) return false;
  if (BUILDINGS[state.build]) return !g.canBuild(p, state.build, t);
  return true;
}

// ------------------------------------------------------------------ HUD
let hudTick = -1;
function updateHud() {
  const g = state.game, p = myPlayer();
  if (!g || !p) return;
  if (g.tick === hudTick && !state.dirtyHud) return;
  hudTick = g.tick;
  state.dirtyHud = false;

  // spawn phase / timer
  const inSpawn = g.tick < g.spawnTicks;
  const secs = inSpawn ? Math.ceil((g.spawnTicks - g.tick) / 10) : Math.max(0, Math.ceil((g.maxTicks - g.tick) / 10));
  $('timer').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const cm = $('centerMsg');
  if (inSpawn) {
    cm.style.opacity = 1;
    cm.querySelector('.big').textContent = p.spawned ? 'READY' : 'CHOOSE YOUR LAND';
    cm.querySelector('.small').textContent = p.spawned ? `Click elsewhere to move · war begins in ${secs}s` : `Click anywhere on land to place your nation · ${secs}s`;
  } else if (g.tick < g.spawnTicks + 40) {
    cm.style.opacity = 1;
    cm.querySelector('.big').textContent = 'THE WAR BEGINS';
    cm.querySelector('.small').textContent = `Expand, build and outlast ${g.players.length - 2} nations`;
    if (!state.spawnFocused && p.spawnTile >= 0) { state.spawnFocused = true; renderer.glideTo((p.spawnTile % g.w) + 0.5, Math.floor(p.spawnTile / g.w) + 0.5, Math.max(renderer.cam.z, 3)); }
  } else cm.style.opacity = 0;

  // stats
  const max = g.maxTroops(p);
  $('troopsTxt').textContent = fmt(p.troops);
  $('troopRate').textContent = (p.troopRate >= 0 ? '+' : '') + fmt(p.troopRate) + '/s';
  $('troopMeter').style.width = Math.min(100, (p.troops / max) * 100) + '%';
  $('goldTxt').textContent = fmt(p.gold);
  $('goldRate').textContent = '+' + fmt(p.goldRate) + '/s';
  $('sendsTxt').textContent = fmt(p.troops * state.ratio);
  const rf = $('reinforceBtn');
  const rfWait = Math.max(0, p.reinforceAt - g.tick);
  const rfErr = g.reinforceState(p);
  rf.classList.toggle('ready', !rfErr);
  rf.classList.toggle('poor', p.gold < REINFORCE_COST);
  rf.querySelector('.rf-sub').textContent = rfWait > 0 ? `${Math.ceil(rfWait / 10)}s` : fmt(REINFORCE_COST);
  rf.style.setProperty('--cd', rfWait > 0 ? (rfWait / REINFORCE_COOLDOWN) * 100 + '%' : '0%');

  for (const b of $('buildBar').children) {
    const id = b.dataset.id;
    const cost = g.costFor(p, id);
    b.querySelector('.cost').textContent = fmt(cost);
    b.classList.toggle('poor', p.gold < cost);
    const n = BUILDINGS[id] ? p.s[id].length : id === 'battleship' ? p.battleships : 0;
    b.querySelector('.cnt').textContent = n ? n : '';
  }

  // active attacks (outgoing + incoming)
  if (g.tick % 3 === 0) {
    const rows = [];
    for (const a of g.attacks) {
      if (a.dead) continue;
      if (a.attacker === state.me) rows.push({ out: true, a, name: a.target ? g.players[a.target].name : 'Wilderness' });
      else if (a.target === state.me) rows.push({ out: false, a, name: g.players[a.attacker].name });
    }
    for (const u of g.units) if (u.type === 'boat' && u.owner === state.me) rows.push({ out: true, boat: true, a: u, name: u.targetOwner ? g.players[u.targetOwner].name : 'Wilderness' });
    const html = rows.slice(0, 6).map((r) => `<div class="atk ${r.out ? '' : 'def'}">${r.boat ? '⛵ ' : ''}${r.out ? '→' : '←'} ${esc(r.name)} <b>${fmt(r.a.troops)}</b>${r.out && !r.boat ? `<button data-retreat="${r.a.target}" title="Retreat">✕</button>` : ''}</div>`).join('');
    if (html !== state.atkHtml) { $('attacks').innerHTML = html; state.atkHtml = html; }
  }

  // ranking + world control
  if (g.tick % 5 === 0 || state.dirtyRank) {
    state.dirtyRank = false;
    const rank = g.ranking();
    const myRank = rank.indexOf(p) + 1;
    const share = (p.tiles / g.landTotal) * 100;
    $('rankTxt').textContent = p.alive ? `#${myRank} · ${share.toFixed(share < 10 ? 2 : 1)}%` : 'Eliminated';
    const leader = rank[0];
    $('ctrlMe').style.width = Math.min(100, share) + '%';
    $('ctrlLeader').style.width = leader ? Math.min(100, (leader.tiles / g.landTotal) * 100) + '%' : '0';
    $('ctrlMe').style.background = css(renderer.colors[state.me]);
    $('ctrlSub').textContent = leader ? (leader === p ? `You lead · ${share.toFixed(1)}%` : `${leader.name} leads · ${((leader.tiles / g.landTotal) * 100).toFixed(1)}%`) : '';
    $('goalTxt').textContent = `GOAL ${Math.round(WIN_SHARE * 100)}%`;
    if (!$('leaderboard').classList.contains('hidden')) renderBoard(rank);
  }

  // feed
  if (g.events.length && state.feedSeen > g.events.length) state.feedSeen = 0;
  while (state.feedSeen < g.events.length) {
    const e = g.events[state.feedSeen++];
    if (g.tick - e.tick > 60) continue;
    const mine = e.pids.includes(state.me);
    if (!(mine || e.kind === 'elim' || e.kind === 'nuke' || e.kind === 'win' || e.kind === 'info')) continue;
    if (e.kind === 'elim' && !mine && g.players.length > 30 && Math.random() < 0.5) continue;
    const d = document.createElement('div');
    d.className = 'feed-item' + (e.kind === 'nuke' ? ' nuke' : mine ? (e.pids[0] === state.me && e.kind !== 'elim' ? ' good' : ' bad') : '');
    if (e.kind === 'elim' && e.pids[1] === state.me) d.className = 'feed-item good';
    d.textContent = e.text;
    const feed = $('feed');
    feed.prepend(d);
    while (feed.children.length > 5) feed.lastChild.remove();
    setTimeout(() => { d.style.opacity = 0; setTimeout(() => d.remove(), 700); }, 9000);
  }

  // end conditions
  if (!state.ended) {
    if (g.over) endScreen(g.winner === state.me);
    else if (!p.alive && g.tick > g.spawnTicks + 5 && !state.spectating) endScreen(false, true);
  }
  updateTooltip();
}

function renderBoard(rank) {
  const g = state.game, me = myPlayer();
  let rows = rank.slice(0, 12);
  if (me.alive && !rows.includes(me)) rows = [...rows, me];
  $('lbBody').innerHTML = rows.map((p) => {
    const c = css(renderer.colors[p.id]);
    const name = esc(p.name);
    return `<tr class="${p.id === state.me ? 'me' : ''}"><td>${rank.indexOf(p) + 1}</td><td><span class="swatch" style="background:${c}"></span>${name}</td><td>${((p.tiles / g.landTotal) * 100).toFixed(1)}%</td><td>${fmt(p.troops)}</td><td>${fmt(p.gold)}</td></tr>`;
  }).join('');
}

function endScreen(won, eliminated) {
  const g = state.game, p = myPlayer();
  state.ended = true;
  const winner = g.players[g.winner];
  const killer = p.killedBy ? g.players[p.killedBy] : null;
  const card = $('modalCard');
  card.innerHTML = `
    <h2 class="result-title ${won ? 'win' : 'lose'}">${won ? 'VICTORY' : eliminated ? 'ELIMINATED' : 'DEFEAT'}</h2>
    <p class="result-sub">${won ? 'The world is yours, Commander.' : eliminated ? (killer ? `Your nation fell to ${esc(killer.name)}.` : 'Your nation has fallen.') : `${winner ? esc(winner.name) : 'Another nation'} won the war.`}</p>
    <div class="stats-grid">
      <div><b>${fmt(Math.max(p.tiles, 0))}</b><span>Tiles held</span></div>
      <div><b>${Math.floor(g.tick / 600)}:${String(Math.floor(g.tick / 10) % 60).padStart(2, '0')}</b><span>Time</span></div>
    </div>
    ${g.over ? '' : '<button class="mid-btn" id="specBtn">Keep watching</button>'}
    <button class="big-btn" id="menuBtn">Main menu</button>`;
  $('modal').classList.remove('hidden');
  $('menuBtn').onclick = () => leaveToMenu();
  const sb = $('specBtn');
  if (sb) sb.onclick = () => { state.spectating = true; state.ended = false; $('modal').classList.add('hidden'); };
}

// ------------------------------------------------------------------ tooltip & nuke info
function updateTooltip() {
  const g = state.game, t = state.hoverTile, tip = $('tooltip'), ni = $('nukeInfo');
  const { x, y } = state.mouse;
  const place = (el) => {
    const r = el.getBoundingClientRect();
    el.style.left = Math.min(window.innerWidth - r.width - 8, x + 16) + 'px';
    el.style.top = Math.min(window.innerHeight - r.height - 8, y + 16) + 'px';
  };
  if (state.build && NUKES[state.build] && t >= 0) {
    const me = myPlayer(), kind = state.build, R = NUKES[kind].radius, w = g.w;
    let tiles = 0, sams = 0;
    const cx = t % w, cy = Math.floor(t / w);
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dy * dy > R * R) continue;
      const xx = cx + dx, yy = cy + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= g.h) continue;
      const o = g.owner[yy * w + xx];
      if (o && o !== state.me) tiles++;
    }
    for (const s of g.structs.values()) {
      if (s.type !== 'sam' || s.owner === state.me) continue;
      const dx = (s.tile % w) - cx, dy = Math.floor(s.tile / w) - cy;
      if (dx * dx + dy * dy <= SAM_RADIUS * SAM_RADIUS) sams++;
    }
    const tgt = g.owner[t] ? g.players[g.owner[t]] : null;
    const cost = g.costFor(me, kind);
    const ready = me.s.silo.some((s) => s.cooldown <= 0);
    ni.innerHTML = `<div class="title">Launch ${UNITS_BUY[kind].name}</div>
      <div class="row2"><span>Cost</span><span class="${me.gold < cost ? 'warn' : ''}">${fmt(cost)} gold</span></div>
      <div class="row2"><span>Blast radius</span><span>${R} tiles (${tiles} enemy land)</span></div>
      <div class="row2"><span>Target</span><span>${tgt ? esc(tgt.name) : 'Unclaimed'}</span></div>
      <div class="row2"><span>Air defense</span><span class="${sams ? 'warn' : ''}">${sams ? sams + ' SAM' + (sams > 1 ? 's cover' : ' covers') + ' this target' : 'None'}</span></div>
      <div class="hint">${!me.s.silo.length ? '<span class="warn">Build a Missile Launcher first</span>' : !ready ? 'Launchers reloading…' : 'Click to launch · Right-click or Esc to cancel'}</div>`;
    ni.classList.remove('hidden');
    tip.classList.add('hidden');
    place(ni);
    return;
  }
  ni.classList.add('hidden');
  if (t < 0 || !g || state.build || state.dragging) { tip.classList.add('hidden'); return; }
  const o = g.owner[t];
  if (!o) { tip.classList.add('hidden'); return; }
  const p = g.players[o];
  tip.innerHTML = `<b style="color:${css(renderer.colors[o])}">${esc(p.name)}</b>${p.human ? ' <small>(player)</small>' : ''}
    <div class="row2"><span>Troops</span><span>${fmt(p.troops)}</span></div>
    <div class="row2"><span>Land</span><span>${((p.tiles / g.landTotal) * 100).toFixed(2)}%</span></div>
    <div class="row2"><span>Gold</span><span>${fmt(p.gold)}</span></div>`;
  tip.classList.remove('hidden');
  place(tip);
}

let toastTimer = 0;
function toast(msg, bad = true) {
  const el = $('toast');
  el.textContent = msg;
  el.style.background = bad ? 'rgba(150,30,30,0.92)' : 'rgba(20,32,48,0.92)';
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

// ------------------------------------------------------------------ input
function clickTile(t, shift) {
  const g = state.game, p = myPlayer();
  if (!g || !p || t < 0) return;
  if (g.tick < g.spawnTicks) {
    if (!g.type[t]) return;
    if (g.owner[t] && g.owner[t] !== state.me) return toast('That land is already taken');
    sendIntent({ t: 'spawn', tile: t });
    return;
  }
  if (!p.alive) return;
  if (state.build) {
    const kind = state.build;
    if (NUKES[kind]) {
      if (!p.s.silo.length) return toast('You need a Missile Launcher');
      if (p.gold < g.costFor(p, kind)) return toast('Not enough gold');
      if (!p.s.silo.some((s) => s.cooldown <= 0)) return toast('Missile launchers are reloading');
      sendIntent({ t: 'nuke', kind, tile: t });
    } else if (kind === 'battleship') {
      if (!p.s.port.length) return toast('You need a Port first');
      if (p.gold < g.costFor(p, kind)) return toast('Not enough gold');
      sendIntent({ t: 'build', kind, tile: t });
    } else {
      const err = g.canBuild(p, kind, t);
      if (err) return toast(err);
      sendIntent({ t: 'build', kind, tile: t });
    }
    if (!shift) selectBuild(kind);
    return;
  }
  // battleship selection / movement
  const ship = shipAt(t);
  if (ship && ship.owner === state.me) { state.selectedShip = ship.id; renderer.selected = ship.id; toast('Battleship selected — click water to move it', false); return; }
  if (state.selectedShip != null && !g.type[t]) {
    sendIntent({ t: 'move', unit: state.selectedShip, tile: t });
    state.selectedShip = null; renderer.selected = null;
    return;
  }
  state.selectedShip = null; renderer.selected = null;
  if (!g.type[t]) return;
  if (g.owner[t] === state.me) return;
  if (p.troops * state.ratio < 1) return toast('Not enough troops');
  if (!g.bordersPlayer(p, g.owner[t]) && p.boats >= 3) return toast('Maximum 3 boats at sea');
  sendIntent({ t: 'attack', tile: t, ratio: state.ratio });
}

function shipAt(t) {
  const g = state.game, w = g.w, x = t % w, y = Math.floor(t / w);
  const R = Math.max(2, 12 / renderer.cam.z);
  let best = null, bd = R * R;
  for (const u of g.units) {
    if (u.type !== 'battleship') continue;
    const ut = g.unitTile(u), dx = (ut % w) - x, dy = Math.floor(ut / w) - y, d = dx * dx + dy * dy;
    if (d <= bd) { bd = d; best = u; }
  }
  return best;
}

const pointers = new Map();
let pinchDist = 0, downAt = null, dragVel = { x: 0, y: 0, t: 0 };
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  renderer.stopCamera();
  if (pointers.size === 1) { downAt = { x: e.clientX, y: e.clientY, button: e.button, time: performance.now() }; state.dragging = false; dragVel = { x: 0, y: 0, t: performance.now() }; }
  if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinchDist = Math.hypot(a.x - b.x, a.y - b.y); downAt = null; }
});
canvas.addEventListener('pointermove', (e) => {
  state.mouse = { x: e.clientX, y: e.clientY };
  state.hoverTile = renderer.map ? renderer.tileAt(e.clientX, e.clientY) : -1;
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  if (pointers.size === 2) {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDist > 0) renderer.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinchDist);
    pinchDist = d;
    return;
  }
  const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
  if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 6) state.dragging = true;
  if (state.dragging) {
    renderer.pan(dx, dy);
    const tnow = performance.now(), ddt = Math.max(1, tnow - dragVel.t);
    const k = Math.min(1, ddt / 60);
    dragVel = { x: dragVel.x * (1 - k) + (dx / ddt) * 1000 * k, y: dragVel.y * (1 - k) + (dy / ddt) * 1000 * k, t: tnow };
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
});
const endPointer = (e) => {
  const had = pointers.delete(e.pointerId);
  if (!had) return;
  if (downAt && !state.dragging && pointers.size === 0) {
    if (downAt.button === 2) { cancelModes(); }
    else if (state.mode === 'game') clickTile(renderer.tileAt(e.clientX, e.clientY), e.shiftKey);
  }
  if (state.dragging && pointers.size === 0 && performance.now() - dragVel.t < 80 && Math.hypot(dragVel.x, dragVel.y) > 150) renderer.vel = { x: dragVel.x, y: dragVel.y };
  if (pointers.size === 0) { downAt = null; setTimeout(() => (state.dragging = false), 0); }
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); downAt = null; });
canvas.addEventListener('pointerleave', () => { state.hoverTile = -1; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  renderer.smoothZoom(e.clientX, e.clientY, Math.exp(-Math.max(-300, Math.min(300, e.deltaY)) * 0.0022));
}, { passive: false });

function cancelModes() {
  if (state.build) selectBuild(state.build);
  state.selectedShip = null; renderer.selected = null;
}

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (state.mode !== 'game') return;
  const k = e.key.toLowerCase();
  const item = ITEMS.find((i) => i.key === k);
  if (item) return selectBuild(item.id);
  if (k === 'escape') { cancelModes(); $('help').classList.add('hidden'); }
  if (k === 'q' || k === 'e') {
    const i = RATIOS.indexOf(state.ratio);
    setRatio(RATIOS[Math.max(0, Math.min(RATIOS.length - 1, i + (k === 'e' ? 1 : -1)))]);
  }
  if (k === ' ') { e.preventDefault(); centerOnMe(); }
  if (k === 'l') toggleBoard();
  if (k === 'r') buyReinforcements();
  if (k === 'h') $('help').classList.toggle('hidden');
});

function centerOnMe() {
  const p = myPlayer();
  if (!p || !p.tiles) return;
  renderer.glideTo(p.sumX / p.tiles, p.sumY / p.tiles, Math.max(renderer.cam.z, 2.5));
}
function toggleBoard() {
  $('leaderboard').classList.toggle('hidden');
  state.dirtyRank = true;
}

function buyReinforcements() {
  const g = state.game, p = myPlayer();
  if (!g || !p) return;
  const err = g.reinforceState(p);
  if (err) return toast(err);
  sendIntent({ t: 'reinforce' });
}
$('reinforceBtn').onclick = buyReinforcements;

$('attacks').addEventListener('click', (e) => {
  const b = e.target.closest('[data-retreat]');
  if (b) sendIntent({ t: 'retreat', target: +b.dataset.retreat });
});
$('btnExit').onclick = () => { if (confirm('Leave this game?')) leaveToMenu(); };
$('btnHelp').onclick = () => $('help').classList.toggle('hidden');
$('closeHelp').onclick = () => $('help').classList.add('hidden');
$('btnBoard').onclick = toggleBoard;
$('btnHome').onclick = centerOnMe;
$('btnSpeed').onclick = () => {
  state.speed = state.speed === 1 ? 2 : state.speed === 2 ? 4 : 1;
  $('btnSpeed').querySelector('span').textContent = state.speed + 'x';
};

// ------------------------------------------------------------------ boot
(async function boot() {
  try {
    await loadMap();
  } catch (err) {
    $('loadingTxt').textContent = 'Failed to load the map. Please refresh.';
    return;
  }
  $('loading').classList.add('hidden');
  showScreen('menu');
  const room = new URLSearchParams(location.search).get('room');
  if (room && /^[A-Za-z0-9]{4,12}$/.test(room)) {
    $('codeInput').value = room.toUpperCase();
    document.querySelector('.tab[data-tab="multi"]').click();
    joinRoom(room.toUpperCase());
  }
  requestAnimationFrame(frame);
})();

// debugging handle
window.__tc = { state, renderer };
