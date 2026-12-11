// App controller: menus, lobby, chat, game loop, input and HUD.
import { Game } from './engine/game.js';
import { peaceChance } from './engine/ai.js';
import {
  TICK_MS, BUILDINGS, UNITS_BUY, NUKES, WIN_SHARE, REINFORCE_COST, REINFORCE_COOLDOWN, MAX_LEVEL, DIFFICULTY,
  CITY_TROOPS, FACTORY_GOLD, PORT_GOLD, ALLY_REQUEST_TICKS, GOLD_REQUEST_SHARE, GOLD_REQUEST_COOLDOWN, BETRAYAL_LOSS, WAR_DELAY, WAR_CALL_COOLDOWN, PEACE_COOLDOWN,
  TRAIN_GOLD, TRAIN_GOLD_LEVEL,
} from './engine/constants.js';
import { Renderer, fmt, css, playerColor } from './render.js';
import { NetClient } from './net.js';
import { iconDataURL } from './icons.js';
import { acct, loadAccount, renderBar, playerProfile, startTicket, claimWin, openAcct, fmtFlags } from './account.js';
import { PERKS, WIN_FLAGS } from './shop.js';
import { isProfane } from './profanity.js';

const $ = (id) => document.getElementById(id);
// The HUD refreshes every tick. Writing a value that hasn't changed still makes the
// browser redo style and layout, so these only touch the DOM on a real change.
function setText(el, v) { if (typeof el === 'string') el = $(el); if (el.textContent !== v) el.textContent = v; }
function setStyle(el, prop, v) { if (typeof el === 'string') el = $(el); const k = '_st_' + prop; if (el[k] !== v) { el[k] = v; el.style[prop] = v; } }
// Update el to match html while keeping the nodes that are still there. Panels that
// refresh several times a second (menus, attack list, leaderboard) must not swap out
// a button between the press and the release, or the click is lost.
const patchTpl = document.createElement('template');
function patch(el, html) {
  if (typeof el === 'string') el = $(el);
  if (el._html === html) return;
  el._html = html;
  patchTpl.innerHTML = html;
  syncNodes(el, patchTpl.content);
}
function syncNodes(a, b) {
  const want = [...b.childNodes];
  for (let i = 0; i < want.length; i++) {
    const n = want[i], o = a.childNodes[i];
    if (!o) { a.appendChild(n); continue; }
    if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName || (n.nodeType === 1 && o.getAttribute('data-key') !== n.getAttribute('data-key'))) { a.replaceChild(n, o); continue; }
    if (n.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; continue; }
    for (const at of [...o.attributes]) if (!n.hasAttribute(at.name)) o.removeAttribute(at.name);
    for (const at of n.attributes) if (o.getAttribute(at.name) !== at.value) o.setAttribute(at.name, at.value);
    syncNodes(o, n);
  }
  while (a.childNodes.length > want.length) a.removeChild(a.lastChild);
}
// restart a CSS animation class on an element
function replay(el, cls) { if (typeof el === 'string') el = $(el); el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }
const pct = (v) => Math.round(v * 10) / 10 + '%';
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
  paused: false,         // singleplayer only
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
  ctx: null,             // open context menu { tile, kind, id }
  reqCards: new Map(),
  warsSeen: new Set(),
  answered: new Set(),
  flash: null,
};

// ------------------------------------------------------------------ loading
// the terrain is ~500 KB raw but ~80 KB gzipped: fetch the packed copy where the
// browser can unpack it, the raw file otherwise
async function fetchTerrain() {
  if (typeof DecompressionStream === 'function') {
    try {
      const r = await fetch('/map.bin.gz');
      if (r.ok) return await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    } catch {}
  }
  return (await fetch('/map.bin')).arrayBuffer();
}
async function loadMap() {
  const [meta, bin] = await Promise.all([
    fetch('/map.json').then((r) => r.json()),
    fetchTerrain(),
  ]);
  state.map = { ...meta, terrain: new Uint8Array(bin) };
  renderer.setMap(state.map);
  prepareSeas(state.map);
}

// Ocean routes use precomputed landmarks (~0.2s on a laptop, more on a phone).
// They are built in a background worker while the player is on the menu, so neither
// loading nor the first ships of a match have to wait. If the worker can't run, a
// game computes them itself when first needed.
function prepareSeas(map) {
  try {
    const wk = new Worker('/js/engine/prep-worker.js', { type: 'module' });
    wk.onmessage = (e) => { Game.installLandmarks(map, e.data); wk.terminate(); };
    wk.onerror = () => wk.terminate();
    wk.postMessage({ w: map.w, h: map.h, terrain: map.terrain });
  } catch {}
}

// ------------------------------------------------------------------ menu
const nameInput = $('nameInput');
nameInput.value = localStorage.getItem('tc_name') || '';
const playerName = () => {
  if (acct.account) return acct.account.name;
  let n = nameInput.value.trim().slice(0, 20) || 'Commander';
  if (isProfane(n)) { n = 'Commander'; nameInput.value = ''; toast('That name is not allowed'); }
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
    document.querySelectorAll('.tab').forEach((t) => { t.classList.toggle('active', t === tab); t.setAttribute('aria-selected', String(t === tab)); });
    $('tab-single').classList.toggle('hidden', tab.dataset.tab !== 'single');
    $('tab-multi').classList.toggle('hidden', tab.dataset.tab !== 'multi');
  });
}

function showScreen(name) {
  $('menu').classList.toggle('hidden', name !== 'menu');
  $('lobby').classList.toggle('hidden', name !== 'lobby');
  $('hud').classList.toggle('hidden', name !== 'game');
  $('modal').classList.add('hidden');
  document.body.classList.toggle('ingame', name === 'game');
  document.body.classList.toggle('home', name === 'menu');
  document.body.classList.toggle('in-lobby', name === 'lobby');
  $('chat').classList.toggle('hidden', !state.net || name === 'menu');
  if (name !== 'game') setPaused(false);
  closeCtx();
  state.mode = name;
}

$('playSingle').onclick = () => {
  const btn = $('playSingle');
  if (btn.classList.contains('busy')) return;
  btn.classList.add('busy');
  setTimeout(() => { btn.classList.remove('busy'); launchSingle(); }, 380);
};
function launchSingle() {
  const cfg = {
    seed: (Math.random() * 4294967295) >>> 0,
    humans: [playerProfile(playerName())],
    nations: +segValue('spNations'),
    difficulty: segValue('spDifficulty'),
    duration: +segValue('spDuration'),
    spawnSeconds: 12,
  };
  if (state.net) { state.net.close(); state.net = null; }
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
  const ok = /^[A-Z0-9]{4,12}$/.test(code);
  $('joinError').textContent = ok ? '' : 'Enter a valid room code (4–12 letters or numbers)';
  if (!ok) replay(document.querySelector('.join-row'), 'shake-x');
  $('codeInput').toggleAttribute('aria-invalid', !ok);
  if (ok) joinRoom(code);
  else toast('Enter a valid room code');
};
$('codeInput').addEventListener('input', () => { $('joinError').textContent = ''; $('codeInput').removeAttribute('aria-invalid'); });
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
  $('lobbyKind').textContent = code.startsWith('P') ? 'Public match' : 'Private room';
  $('chatLog').innerHTML = '';
  history.replaceState(null, '', code.startsWith('P') ? '/' : `/?room=${code}`);
  state.net = new NetClient(code, playerName(), acct.token, {
    onLobby(m) {
      state.lobby = m;
      const ul = $('lobbyPlayers');
      const max = m.public ? 16 : Math.max(4, m.players.length + 1);
      let html = m.players.map((p, i) => {
        const col = css(playerColor(i + 1, i === m.you));
        return `<li style="${p.online ? '' : 'opacity:.45'}"><span class="av" style="background:${col}">${esc((p.name[0] || '?').toUpperCase())}</span><span class="nm">${esc(p.name)}${i === m.you ? ' (you)' : ''}</span>${i === m.host && !m.public ? '<em>HOST</em>' : ''}</li>`;
      }).join('');
      for (let i = m.players.length; i < Math.min(max, m.players.length + 2); i++) html += '<li class="empty"><span class="av">?</span><span class="nm">Waiting…</span></li>';
      ul.innerHTML = html;
      setSeg('mpDifficulty', m.settings.difficulty);
      setSeg('mpNations', m.settings.nations);
      setSeg('mpDuration', m.settings.duration);
      const isHost = m.you === m.host && !m.public;
      for (const id of ['mpDifficulty', 'mpNations', 'mpDuration']) $(id).classList.toggle('locked', !isHost);
      $('startRoom').classList.toggle('hidden', !isHost);
      $('copyLink').classList.toggle('hidden', m.public);
      $('lobbyKind').textContent = m.public ? 'Public match' : 'Private room';
      state.lobbyClockSkew = m.now - Date.now();
      if (state.mode !== 'game') { showScreen('lobby'); }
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
    onChat(m) { addChat(m.from, m.text, m.pid); },
    onError(m) { alert(m.error); leaveToMenu(); },
    onNotice(m) { if (state.mode === 'lobby') $('lobbyInfo').textContent = m.text; else addChat(null, m.text); },
    onClosed(reason) {
      if (state.mode === 'game' && !state.ended) toast('Disconnected: ' + reason);
      if (state.mode === 'lobby') leaveToMenu();
    },
  });
  showScreen('lobby');
}

function updateLobbyInfo() {
  const m = state.lobby;
  if (!m || state.mode !== 'lobby') return;
  const n = m.players.length;
  const online = m.players.filter((p) => p.online).length;
  const min = m.minPlayers || 2;
  if (m.public) {
    if (!m.startAt) $('lobbyInfo').textContent = `${n}/16 players · waiting for at least ${min} players…`;
    else {
      const left = Math.max(0, Math.ceil((m.startAt - (Date.now() + (state.lobbyClockSkew || 0))) / 1000));
      $('lobbyInfo').textContent = `${n}/16 players · starting in ${left}s`;
    }
  } else if (online < min) {
    $('lobbyInfo').textContent = `${n} player${n === 1 ? '' : 's'} · invite at least ${min - online} more to start`;
  } else {
    $('lobbyInfo').textContent = `${n} players ready · ${m.you === m.host ? 'you are the host — start when ready' : 'waiting for the host to start'}`;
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
  for (const el of state.reqCards.values()) el.remove();
  state.reqCards.clear();
  showScreen('menu');
}

// ------------------------------------------------------------------ chat
function chatColor(pid) {
  if (!pid) return '#8a9ab0';
  if (state.game && renderer.colors && renderer.colors[pid]) return css(renderer.colors[pid]);
  const me = state.lobby ? state.lobby.you + 1 : 0;
  return css(playerColor(pid, pid === me));
}
function addChat(from, text, pid) {
  const log = $('chatLog');
  const d = document.createElement('div');
  d.className = 'msg';
  d.innerHTML = from ? `<b style="color:${chatColor(pid)}">${esc(from)}</b>${esc(text)}` : `<i style="color:#8a9ab0">${esc(text)}</i>`;
  log.appendChild(d);
  while (log.children.length > 40) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
  setTimeout(() => d.classList.add('faded'), 14000);
}
const chatInput = $('chatInput');
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (text && state.net) state.net.chat(text.slice(0, 140));
  chatInput.value = '';
  chatInput.blur();
});
chatInput.addEventListener('focus', () => $('chat').classList.add('open'));
chatInput.addEventListener('blur', () => $('chat').classList.remove('open'));
chatInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { chatInput.value = ''; chatInput.blur(); } e.stopPropagation(); });

// ------------------------------------------------------------------ game start
function startGame(cfg, me) {
  state.cfg = cfg;
  // a win only earns flags for a match that was started while logged in
  state.ticket = null; state.winClaimed = false;
  const tk = startTicket();
  tk.then((t) => { if (state.cfg === cfg) state.ticket = t; });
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
  state.atkHtml = '';
  state.warsSeen = new Set();
  state.answered = new Set();
  state.flash = null;
  closePeace();
  state.lastRank = 0;
  state.lastGold = null;
  state.lastTroops = null;
  state.warHtml = null;
  $('warBanner').classList.add('hidden');
  for (const el of state.reqCards.values()) el.remove();
  state.reqCards.clear();
  $('feed').innerHTML = '';
  $('btnSpeed').classList.toggle('hidden', !state.local);
  $('btnPause').classList.toggle('hidden', !state.local);
  setPaused(false);
  $('btnSpeed').querySelector('span').textContent = '1x';
  attract = null;
  renderer.setGame(state.game, me);
  renderer.allies = new Set();
  renderer.fitWorld();
  buildDock();
  const p = state.game.players[me];
  $('myName').textContent = p.name;
  $('myBadge').textContent = (p.name[0] || '?').toUpperCase();
  $('myBadge').style.background = css(renderer.colors[me]);
  showScreen('game');
  if (!localStorage.getItem('tc_helpSeen2')) { $('help').classList.remove('hidden'); localStorage.setItem('tc_helpSeen2', '1'); }
}

function sendIntent(it) {
  if (!state.game || state.ended && !state.spectating) return;
  if (state.local) state.pending.push([state.me, it]);
  else state.net?.intent(it);
}

// ------------------------------------------------------------------ main loop
let last = performance.now(), miniAt = 0, frameError = false;
function frame(now) {
  // schedule the next frame first, so one bad frame can never stop the game
  requestAnimationFrame(frame);
  try { step(now); } catch (err) { if (!frameError) { frameError = true; console.error(err); } }
}
function step(now) {
  const dt = Math.min(1000, now - last);
  last = now;
  const g = state.game;
  if (g) {
    if (state.local) {
      if (!g.over && !state.paused) {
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
      // a short catch-up (e.g. after a network hiccup) just fast-forwards; the
      // full-screen notice only appears if it is still catching up after a second
      if (state.turns.length < 100) state.behindSince = 0;
      else if (!state.behindSince) state.behindSince = now;
      const longCatchUp = state.behindSince && now - state.behindSince > 1000;
      $('loading').classList.toggle('hidden', !longCatchUp);
      if (longCatchUp) $('loadingTxt').textContent = `Catching up… ${state.turns.length} turns`;
    }
    updateHud();
  } else if (renderer.map && (state.mode === 'menu' || state.mode === 'lobby')) {
    stepAttract(dt);
    homeCamera(now);
  } else if (renderer.map) {
    // slow drift across the world behind the menus
    const t = now / 1000;
    renderer.cam.z = Math.max(renderer.vw / renderer.map.w, renderer.vh / renderer.map.h) * 1.25 + Math.min(renderer.vw / renderer.map.w, renderer.vh / renderer.map.h) * 0.9;
    renderer.cam.x = renderer.map.w * (0.5 + 0.3 * Math.sin(t * 0.035));
    renderer.cam.y = renderer.map.h * (0.45 + 0.1 * Math.sin(t * 0.05));
    renderer.clampCam();
  }
  renderer.draw(g ? { hoverTile: state.hoverTile, mode: state.build, valid: buildValid(), upgrade: upgradeTarget() } : null);
  if (g && now - miniAt > 250 && !$('minimapWrap').classList.contains('hidden') && $('minimapWrap').offsetParent) { miniAt = now; renderer.drawMinimap($('minimap')); }
}

// Homepage and lobby composition: Europe, the Mediterranean and North Africa are
// framed in the open space left by the wordmark and the panel, with a very slow
// sway. The camera eases toward that framing, so moving between the two screens
// (or back from a game) glides instead of jumping.
const HOME_LON = [-13, 40], HOME_LAT = [63, 15];
function homeCamera(now) {
  const m = renderer.map, vw = renderer.vw, vh = renderer.vh;
  const lonX = (lon) => ((lon + 180) / 360) * m.w;
  const latY = (lat) => ((m.latTop - lat) / (m.latTop - m.latBottom)) * m.h;
  const bx0 = lonX(HOME_LON[0]), bx1 = lonX(HOME_LON[1]), by0 = latY(HOME_LAT[0]), by1 = latY(HOME_LAT[1]);
  const scr = document.getElementById(state.mode);
  const brand = scr.querySelector('.home-brand').getBoundingClientRect();
  const panel = scr.querySelector('.home-panel').getBoundingClientRect();
  let r;
  if (panel.left > vw * 0.4) r = { l: 24, r: panel.left - 32, t: brand.top + brand.height * 0.45, b: vh - 24 }; // side by side
  else r = { l: 0, r: vw, t: 0, b: Math.max(panel.top, vh * 0.3) };                                           // stacked (phone)
  const rw = Math.max(80, r.r - r.l), rh = Math.max(80, r.b - r.t);
  // never magnify past the painted map's native resolution, so coastlines stay crisp
  const z = Math.min(rw / (bx1 - bx0), rh / (by1 - by0), (renderer.art ? renderer.art.scale : 3) * 0.86);
  const t = now / 1000;
  const tx = (bx0 + bx1) / 2 - ((r.l + r.r) / 2 - vw / 2) / z + Math.sin(t * 0.05) * 2.2;
  const ty = (by0 + by1) / 2 - ((r.t + r.b) / 2 - vh / 2) / z + Math.sin(t * 0.037) * 1.4;
  const cam = renderer.cam, dt = Math.min(0.1, (now - (homeCamera.last || now)) / 1000);
  homeCamera.last = now;
  const far = Math.abs(Math.log(cam.z / z)) > 3 || !homeCamera.started;
  const k = far ? 1 : 1 - Math.exp(-dt * 3.5);
  homeCamera.started = true;
  cam.z *= Math.pow(z / cam.z, k);
  cam.x += (tx - cam.x) * k;
  cam.y += (ty - cam.y) * k;
  renderer.clampCam();
}

// ------------------------------------------------------------------ dock (build bar + ratios)
const ITEMS = [
  ...Object.entries(BUILDINGS).map(([k, v]) => ({ id: k, ...v })),
  ...Object.entries(UNITS_BUY).map(([k, v]) => ({ id: k, ...v })),
];
const RATIOS = [0.1, 0.25, 0.35, 0.5, 0.75, 1];
const EFFECT = {
  city: (lv) => `+${fmt(CITY_TROOPS)} max troops per level · you have ${lv} level${lv === 1 ? '' : 's'}`,
  factory: (lv) => `+${fmt(FACTORY_GOLD * 10)} gold/s per level and railways · trains pay ${fmt(TRAIN_GOLD)} +${fmt(TRAIN_GOLD_LEVEL)} per upgrade`,
  port: () => `+${fmt(PORT_GOLD * 10)} gold/s · upgrades send trade ships more often`,
  defense: () => 'Triples defence in its radius · upgrades widen and strengthen it',
  sam: () => `Shoots down missiles within its radius · level N stops N missiles every 15s · upgrades add range`,
  silo: () => `Launches missiles within its range · level N fires N missiles every 15s · upgrades add range`,
};

function buildDock() {
  const bar = $('buildBar');
  bar.innerHTML = '';
  const p = myPlayer();
  for (const it of ITEMS) {
    if (it.perk && !(p && state.game.hasPerk(p, it.id))) continue; // account unlocks only
    const b = document.createElement('button');
    b.className = 'bitem' + (it.id === 'battleship' || (it.perk && it.id === ITEMS.find((x) => x.perk && p && state.game.hasPerk(p, x.id))?.id) ? ' sep' : '');
    b.dataset.id = it.id;
    b.innerHTML = `<span class="key">${it.key}</span><span class="cnt"></span><img alt="" src="${iconDataURL(it.id, 64)}"><span class="cost"></span>`;
    b.onclick = () => selectBuild(it.id);
    b.onmouseenter = () => showBuildTip(it.id, b);
    b.onmouseleave = () => $('buildTip').classList.add('hidden');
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
function showBuildTip(id, el) {
  const g = state.game, p = myPlayer();
  if (!g || !p) return;
  const it = ITEMS.find((i) => i.id === id);
  const cost = g.costFor(p, id);
  const isB = !!BUILDINGS[id];
  const tip = $('buildTip');
  tip.innerHTML = `<div class="tt-head"><img src="${iconDataURL(id, 48)}" width="24" height="24" alt="">${it.name} <small>key ${it.key}</small></div>
    <div class="bt-desc">${esc(it.desc)}</div>
    <div class="row2"><span>Cost</span><span class="${p.gold < cost ? 'warn' : ''}">${fmt(cost)} gold</span></div>
    ${isB ? `<div class="row2"><span>Owned</span><span>${p.s[id].length} · ${p.lv[id]} levels</span></div>
    <div class="hint">${EFFECT[id] ? EFFECT[id](p.lv[id]) : ''}</div>
    <div class="hint" style="color:#ffd27a">Click one of your ${it.name}s to upgrade it (max Lv ${MAX_LEVEL})</div>` : ''}`;
  tip.classList.remove('hidden');
  const r = el.getBoundingClientRect(), tr = tip.getBoundingClientRect();
  tip.style.left = Math.max(8, Math.min(window.innerWidth - tr.width - 8, r.left + r.width / 2 - tr.width / 2)) + 'px';
  tip.style.top = (r.top - tr.height - 10) + 'px';
}
function setRatio(v) {
  state.ratio = v;
  localStorage.setItem('tc_ratio', v);
  for (const b of $('ratios').children) b.classList.toggle('on', +b.dataset.v === v);
}
function selectBuild(id) {
  if (id === 'antimatter') return fireAntimatter();
  const g0 = state.game, p0 = myPlayer();
  if (UNITS_BUY[id]?.perk && !(g0 && p0 && g0.hasPerk(p0, id))) return;
  state.build = state.build === id ? null : id;
  state.selectedShip = null;
  renderer.selected = null;
  closeCtx();
  for (const b of $('buildBar').children) { b.classList.toggle('sel', b.dataset.id === state.build); if (b.dataset.id === state.build) replay(b, 'pop'); }
  if (state.build) {
    const it = ITEMS.find((i) => i.id === id);
    toast(BUILDINGS[id] ? `${it.name}: click your land to build, or one of your ${it.name}s to upgrade it` : `${it.name}: ${it.desc}`, false);
  }
}

function myPlayer() { return state.game?.players[state.me]; }

function fireAntimatter() {
  const g = state.game, p = myPlayer();
  if (!g || !p) return;
  const err = g.antimatterState(p);
  if (err) return toast(err);
  const names = g.antimatterTargets(p).map((id) => g.players[id].name).join(' and ');
  if (!confirm(`Detonate the Antimatter Bomb for ${fmt(g.costFor(p, 'antimatter'))} gold?\n\n${names} will be wiped off the map. You can only do this once per game.`)) return;
  sendIntent({ t: 'antimatter' });
}

// own structure near a tile (structures are a single tile: be forgiving)
function structNear(t, owner, type) {
  const g = state.game;
  if (!g || t < 0) return null;
  const w = g.w, x = t % w, y = Math.floor(t / w), R = Math.max(1, Math.round(9 / renderer.cam.z));
  let best = null, bd = Infinity;
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
    const xx = x + dx, yy = y + dy;
    if (xx < 0 || yy < 0 || xx >= w || yy >= g.h) continue;
    const s = g.structs.get(yy * w + xx);
    if (!s || (owner && s.owner !== owner) || (type && s.type !== type)) continue;
    const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}
function upgradeTarget() {
  if (!state.build || !BUILDINGS[state.build] || state.hoverTile < 0) return null;
  return structNear(state.hoverTile, state.me, state.build);
}

function buildValid() {
  const g = state.game, p = myPlayer(), t = state.hoverTile;
  if (!g || !p || !state.build || t < 0) return false;
  const up = upgradeTarget();
  if (up) return !g.canUpgrade(p, up.tile);
  if (BUILDINGS[state.build]) return !g.canBuild(p, state.build, t);
  return true;
}

// ------------------------------------------------------------------ HUD
let hudTick = -1;
const FEED_ICON = { ally: '🤝', allyNo: '✋', allyBreak: '💔', betray: '🗡️', war: '⚔️', warCall: '📣', warJoin: '⚔️', peace: '🕊️', peaceReq: '🕊️', peaceNo: '✋', loot: '💰', gold: '💰', allyReq: '📨', nuke: '☢️', elim: '💀', win: '🏆', naval: '⚓', sam: '🛡️', boat: '⛵', info: '📢' };
function updateHud() {
  const g = state.game, p = myPlayer();
  if (!g || !p) return;
  if (g.tick === hudTick && !state.dirtyHud) { updateTooltip(); return; }
  hudTick = g.tick;
  state.dirtyHud = false;

  // spawn phase / timer
  const inSpawn = g.tick < g.spawnTicks;
  const secs = inSpawn ? Math.ceil((g.spawnTicks - g.tick) / 10) : Math.max(0, Math.ceil((g.maxTicks - g.tick) / 10));
  setText('timer', `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
  $('timer').parentElement.classList.toggle('warn', !inSpawn && secs < 120);
  const cm = $('centerMsg');
  if (inSpawn) {
    setStyle(cm, 'opacity', '1');
    setText(cm.querySelector('.big'), p.spawned ? 'READY' : 'CHOOSE YOUR LAND');
    setText(cm.querySelector('.small'), p.spawned ? `Click elsewhere to move · war begins in ${secs}s` : `Click anywhere on land to place your nation · ${secs}s`);
  } else if (g.tick < g.spawnTicks + 40) {
    setStyle(cm, 'opacity', '1');
    setText(cm.querySelector('.big'), 'THE WAR BEGINS');
    setText(cm.querySelector('.small'), `Expand, build and outlast ${g.players.length - 2} nations`);
    if (!state.spawnFocused && p.spawnTile >= 0) { state.spawnFocused = true; renderer.glideTo((p.spawnTile % g.w) + 0.5, Math.floor(p.spawnTile / g.w) + 0.5, Math.max(renderer.cam.z, 3)); }
  } else if (state.flash && performance.now() < state.flash.until) {
    setStyle(cm, 'opacity', '1');
    setText(cm.querySelector('.big'), state.flash.big);
    setText(cm.querySelector('.small'), state.flash.small);
  } else setStyle(cm, 'opacity', '0');
  cm.classList.toggle('war', !inSpawn && g.tick >= g.spawnTicks + 40 && !!state.flash && performance.now() < state.flash.until);

  // stats
  const max = g.maxTroops(p);
  setText('troopsTxt', fmt(p.troops));
  if (state.lastTroops != null && p.troops - state.lastTroops > Math.max(2000, state.lastTroops * 0.06)) gainFx('troopsTxt', p.troops - state.lastTroops);
  state.lastTroops = p.troops;
  setText('troopRate', (p.troopRate >= 0 ? '+' : '') + fmt(p.troopRate) + '/s');
  $('troopRate').classList.toggle('neg', p.troopRate < 0);
  setStyle('troopMeter', 'width', pct(Math.min(100, (p.troops / max) * 100)));
  $('troopMeter').classList.toggle('over', p.troops > max);
  setText('goldTxt', fmt(p.gold));
  if (state.lastGold != null && p.gold - state.lastGold > Math.max(5000, state.lastGold * 0.04)) gainFx('goldTxt', p.gold - state.lastGold);
  state.lastGold = p.gold;
  setText('goldRate', '+' + fmt(p.goldRate) + '/s');
  setText('sendsTxt', fmt(p.troops * state.ratio));
  const rf = $('reinforceBtn');
  const rfWait = Math.max(0, p.reinforceAt - g.tick);
  const rfErr = g.reinforceState(p);
  const rfLocked = !g.hasPerk(p, 'reinforce');
  rf.classList.toggle('ready', !rfErr);
  rf.classList.toggle('locked', rfLocked);
  rf.classList.toggle('poor', p.gold < REINFORCE_COST);
  setText(rf.querySelector('.rf-sub'), rfLocked ? '🔒 ' + fmtFlags(PERKS.reinforce.flags) + ' flags' : rfWait > 0 ? `${Math.ceil(rfWait / 10)}s` : fmt(REINFORCE_COST));
  const cd = rfWait > 0 ? pct((rfWait / REINFORCE_COOLDOWN) * 100) : '0%';
  if (rf._cd !== cd) { rf._cd = cd; rf.style.setProperty('--cd', cd); }

  for (const b of $('buildBar').children) {
    const id = b.dataset.id;
    const cost = g.costFor(p, id);
    setText(b.querySelector('.cost'), fmt(cost));
    b.classList.toggle('poor', p.gold < cost);
    const n = BUILDINGS[id] ? p.s[id].length : id === 'battleship' ? p.battleships : 0;
    setText(b.querySelector('.cnt'), n ? String(n) : '');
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
    const html = rows.slice(0, 6).map((r) => `<div class="atk ${r.out ? '' : 'def'}" data-key="${r.boat ? 'b' + r.a.id : (r.out ? 'o' : 'd') + (r.out ? r.a.target : r.a.attacker)}">${r.boat ? '⛵ ' : ''}${r.out ? '⚔ →' : '🛡 ←'} ${esc(r.name)} <b>${fmt(r.a.troops)}</b>${r.out && !r.boat ? `<button data-retreat="${r.a.target}" title="Retreat">✕</button>` : ''}</div>`).join('');
    patch('attacks', html);
  }

  // alliances
  const allies = g.alliesOf(state.me);
  renderer.allies = new Set(allies);
  renderer.setWarSet(g.enemiesOf(state.me));
  setText('allyCount', '🤝 ' + allies.length);
  updateRequests();
  updateWars();

  // ranking + world control
  if (g.tick % 5 === 0 || state.dirtyRank) {
    state.dirtyRank = false;
    const rank = g.ranking();
    const myRank = rank.indexOf(p) + 1;
    const share = (p.tiles / g.landTotal) * 100;
    setText('rankTxt', p.alive ? `#${myRank} of ${rank.length}` : 'Eliminated');
    if (state.lastRank && p.alive && myRank !== state.lastRank && g.tick > g.spawnTicks + 50) replay('rankTxt', myRank < state.lastRank ? 'rank-up' : 'rank-down');
    state.lastRank = myRank;
    setText('landTxt', share.toFixed(share < 10 ? 2 : 1) + '% land');
    const leader = rank[0];
    setStyle('ctrlMe', 'width', pct(Math.min(100, share)));
    setStyle('ctrlLeader', 'width', leader ? pct(Math.min(100, (leader.tiles / g.landTotal) * 100)) : '0');
    setStyle('ctrlMe', 'background', css(renderer.colors[state.me]));
    setStyle('ctrlMe', 'color', css(renderer.colors[state.me]));
    setText('ctrlSub', leader ? (leader === p ? `👑 You lead with ${share.toFixed(1)}%` : `👑 ${leader.name} leads with ${((leader.tiles / g.landTotal) * 100).toFixed(1)}%`) : '');
    setText('goalTxt', `GOAL ${Math.round(WIN_SHARE * 100)}%`);
    if (!$('leaderboard').classList.contains('hidden')) renderBoard(rank);
  }

  // feed
  if (g.events.length && state.feedSeen > g.events.length) state.feedSeen = 0;
  while (state.feedSeen < g.events.length) {
    const e = g.events[state.feedSeen++];
    if (g.tick - e.tick > 60) continue;
    const mine = e.pids.includes(state.me);
    if (!(mine || e.kind === 'elim' || e.kind === 'nuke' || e.kind === 'win' || e.kind === 'info' || e.kind === 'betray')) continue;
    if (e.kind === 'elim' && !mine && g.players.length > 30 && Math.random() < 0.5) continue;
    if (e.kind === 'allyReq' && e.pids[1] === state.me) continue; // shown as a request card
    let cls = '';
    if (e.kind === 'nuke') cls = 'nuke';
    else if (e.kind === 'ally' || e.kind === 'allyReq' || e.kind === 'gold' || e.kind === 'peace' || e.kind === 'peaceReq') cls = 'ally';
    else if (mine) cls = e.pids[0] === state.me && e.kind !== 'elim' && e.kind !== 'betray' && e.kind !== 'allyNo' ? 'good' : 'bad';
    if (e.kind === 'elim' && e.pids[1] === state.me) cls = 'good';
    if (e.kind === 'betray' && e.pids[1] === state.me) cls = 'good';
    if (e.kind === 'warJoin') cls = e.pids[2] === state.me ? 'bad' : 'good';
    if (e.kind === 'warCall') cls = e.pids[1] === state.me ? 'bad' : 'good';
    if (e.kind === 'war' && e.pids[1] === state.me) cls = 'bad';
    if (e.kind === 'loot') cls = e.pids[0] === state.me ? 'good' : 'bad';
    if (e.kind === 'peaceReq' && e.pids[1] === state.me) continue; // shown as a request card
    if (mine && g.tick - e.tick < 15) celebrate(e);
    const d = document.createElement('div');
    d.className = 'feed-item ' + cls;
    d.innerHTML = `<span class="fi">${FEED_ICON[e.kind] || '•'}</span><span>${esc(e.text)}</span>`;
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
  if (state.ctx && g.tick % 5 === 0) renderCtx();
  updateTooltip();
}

// on phones the banner sits in the left column, above the feed; elsewhere it hangs under World control
const phoneHud = matchMedia('(max-width: 760px)');
function placeWarBanner() {
  const el = $('warBanner');
  if (phoneHud.matches) $('topLeft').insertBefore(el, $('feed'));
  else $('hud').insertBefore(el, $('centerMsg'));
}
phoneHud.addEventListener('change', placeWarBanner);
placeWarBanner();

// "AT WAR WITH X" banner, and a big WAR! when a war we're in begins
function updateWars() {
  const g = state.game, me = state.me, el = $('warBanner');
  const name = (id) => esc(g.players[id].name);
  const allies = g.alliesOf(me);
  const wars = g.enemiesOf(me).map((id) => ({ id, w: g.warEntry(me, id) })).sort((a, b) => b.w.since - a.w.since);
  const rows = [];
  for (const { id, w } of wars) {
    const wait = Math.max(0, w.start - g.tick);
    const key = g.pairKey(me, id) + ':' + w.since;
    if (!wait && !state.warsSeen.has(key)) {
      state.warsSeen.add(key);
      if (g.tick - w.start < 30) {
        replay($('centerMsg').querySelector('.big'), 'punch');
        state.flash = { big: 'WAR!', small: w.by === me ? `You are at war with ${g.players[id].name}` : `${g.players[id].name} went to war with you`, until: performance.now() + 3000 };
      }
    }
    if (rows.length >= 3) continue;
    const secs = Math.floor((g.tick - w.start) / 10);
    const t = wait ? `starts in ${Math.ceil(wait / 10)}s` : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    const friends = allies.filter((a) => g.atWarWith(a, id));
    const sub = friends.length ? `Fighting with you: ${friends.map(name).join(', ')}` : w.by === me ? 'You started this war' : `${name(id)} started this war`;
    rows.push(`<div class="wb ${wait ? 'wait' : ''}" data-key="${id}" data-enemy="${id}"><div class="wb-top">⚔️ AT WAR WITH <b>${name(id)}</b><span class="wb-t">${t}</span></div><div class="wb-sub"><span>${sub}</span><span class="wb-peace">🕊️ Peace</span></div></div>`);
  }
  if (wars.length > 3) rows.push(`<div class="wb-more" data-key="more">+ ${wars.length - 3} more war${wars.length > 4 ? 's' : ''}: ${wars.slice(3, 6).map((x) => name(x.id)).join(', ')}${wars.length > 6 ? '…' : ''}</div>`);
  const html = rows.join('');
  patch(el, html);
  el.classList.toggle('hidden', !html);
  if (state.peaceUI) renderPeace();
}
$('warBanner').addEventListener('click', (e) => {
  const row = e.target.closest('[data-enemy]');
  if (row) openPeace(+row.dataset.enemy);
});

// ---- peace deals: pick terms, see how likely a bot is to accept, send the offer
const PEACE_STEPS = [-25, -10, 0, 10, 25, 50]; // + they pay us, - we pay them
function openPeace(id) {
  const g = state.game;
  if (!g || !g.atWarWith(state.me, id)) return;
  closeCtx();
  state.peaceUI = { id, gold: 0, troops: 0 };
  const el = $('peaceModal');
  el._html = null;
  el.classList.remove('hidden');
  replay(el.firstElementChild || el, 'opening');
  renderPeace();
}
function closePeace() {
  state.peaceUI = null;
  $('peaceModal').classList.add('hidden');
}
function termsText(payer, payee, pct, what, amount) {
  return `${payer} pay${payer === 'You' ? '' : 's'} ${pct}% of ${payer === 'You' ? 'your' : 'their'} ${what} <b>(${fmt(amount)})</b>`;
}
function renderPeace() {
  const g = state.game, me = myPlayer(), P = state.peaceUI, el = $('peaceModal');
  if (!P) return;
  const q = g.players[P.id], w = g.warEntry(state.me, P.id);
  if (!q.alive || !w || !me.alive) { closePeace(); return; }
  const wait = Math.max(0, PEACE_COOLDOWN - (g.tick - (w.peaceAt[state.me] ?? -1e9)));
  const pending = g.pendingRequest('peace', state.me, P.id);
  const secs = Math.max(0, Math.floor((g.tick - w.start) / 10));
  const bar = (a, b) => { const t = a + b || 1; return `<div class="pz-bar"><i style="width:${(a / t) * 100}%;background:${css(renderer.colors[state.me])}"></i><i style="width:${(b / t) * 100}%;background:${css(renderer.colors[P.id])}"></i></div>`; };
  const seg = (key) => PEACE_STEPS.map((v) => `<button data-term="${key}" data-v="${v}" class="${P[key] === v ? 'on' : ''} ${v < 0 ? 'give' : v > 0 ? 'take' : ''}">${v === 0 ? 'None' : v < 0 ? `You ${-v}%` : `They ${v}%`}</button>`).join('');
  const lines = [];
  const add = (pct, what, key) => {
    if (!pct) return;
    if (pct > 0) lines.push(termsText(esc(q.name), 'you', pct, what, q[key] * pct / 100));
    else lines.push(termsText('You', esc(q.name), -pct, what, me[key] * -pct / 100));
  };
  add(P.gold, 'gold', 'gold'); add(P.troops, 'troops', 'troops');
  let odds = '';
  if (q.isBot) {
    const c = peaceChance(g, q, me, P.gold, P.troops);
    odds = `<div class="pz-odds ${c > 0.66 ? 'good' : c > 0.33 ? 'mid' : 'bad'}"><span>${c > 0.66 ? 'Likely to accept' : c > 0.33 ? 'Might accept' : 'Unlikely to accept'}</span><div class="pz-meter"><i style="width:${Math.round(c * 100)}%"></i></div></div>`;
  } else odds = `<div class="pz-odds mid"><span>${esc(q.name)} decides — the offer lasts 20s</span></div>`;
  const html = `<div class="pz-card">
    <div class="pz-head"><div class="nation-badge" style="background:${css(renderer.colors[P.id])}">${esc((q.name[0] || '?').toUpperCase())}</div>
      <div><div class="pz-title">🕊️ Peace with ${esc(q.name)}</div><div class="pz-sub">At war for ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} · ${w.by === state.me ? 'you started it' : 'they started it'}</div></div>
      <button class="pz-x" data-pz="close" aria-label="Close">✕</button></div>
    <div class="pz-vs"><div class="pz-row"><span>Troops</span><span>${fmt(me.troops)} vs ${fmt(q.troops)}</span></div>${bar(me.troops, q.troops)}
      <div class="pz-row"><span>Land</span><span>${((me.tiles / g.landTotal) * 100).toFixed(1)}% vs ${((q.tiles / g.landTotal) * 100).toFixed(1)}%</span></div>${bar(me.tiles, q.tiles)}
      <div class="pz-row"><span>Gold</span><span>${fmt(me.gold)} vs ${fmt(q.gold)}</span></div>${bar(me.gold, q.gold)}</div>
    <div class="pz-label">Gold</div><div class="pz-seg">${seg('gold')}</div>
    <div class="pz-label">Troops</div><div class="pz-seg">${seg('troops')}</div>
    <div class="pz-terms">${lines.length ? lines.join('<br>') : 'A white peace: nobody pays anything'}</div>
    ${odds}
    <button class="pz-send" data-pz="send" ${wait || pending ? 'disabled' : ''}>${pending ? 'Offer sent — waiting for an answer…' : wait ? `You can offer again in ${Math.ceil(wait / 10)}s` : 'Send peace offer'}</button>
    <div class="pz-foot">Peace stops all fighting between you. Breaking it later takes a declaration of war with a 10s warning. Wipe them out instead and you take all their gold.</div>
  </div>`;
  patch(el, html);
}
$('peaceModal').addEventListener('click', (e) => {
  const P = state.peaceUI;
  if (!P) return;
  if (e.target === $('peaceModal')) return closePeace();
  const t = e.target.closest('[data-term]');
  if (t) { P[t.dataset.term] = +t.dataset.v; renderPeace(); return; }
  const b = e.target.closest('[data-pz]');
  if (!b || b.disabled) return;
  if (b.dataset.pz === 'close') closePeace();
  else if (b.dataset.pz === 'send') {
    sendIntent({ t: 'peace', target: P.id, gold: P.gold, troops: P.troops });
    toast(`Peace offer sent to ${state.game.players[P.id].name}`, false);
    setTimeout(() => { if (state.peaceUI) renderPeace(); }, 250);
  }
});

// terms of a peace offer as the receiver sees them (positive % = the receiver pays)
function peaceTermsFor(r, from) {
  const me = myPlayer(), out = [];
  const one = (pct, what, key) => {
    if (pct > 0) out.push(`you pay ${pct}% ${what} <span class="rq-amt">(${fmt(me[key] * pct / 100)})</span>`);
    else if (pct < 0) out.push(`they pay you ${-pct}% ${what} (${fmt(from[key] * -pct / 100)})`);
  };
  one(r.gold, 'gold', 'gold'); one(r.troops, 'troops', 'troops');
  return out.length ? out.join(', ') : 'no payments';
}

// incoming alliance / gold requests
function updateRequests() {
  const g = state.game, box = $('requests');
  const live = new Set();
  for (const r of g.requests) {
    if (r.to !== state.me || state.answered.has(r.id)) continue;
    live.add(r.id);
    let el = state.reqCards.get(r.id);
    const from = g.players[r.from];
    if (!el) {
      el = document.createElement('div');
      el.className = 'req-card ' + r.kind;
      const gold = Math.floor(myPlayer().gold * GOLD_REQUEST_SHARE);
      el.innerHTML = `<div class="rq-top"><span class="rq-ic">${r.kind === 'ally' ? '🤝' : r.kind === 'war' ? '⚔️' : r.kind === 'peace' ? '🕊️' : '💰'}</span><span>${r.kind === 'ally'
        ? `<b style="color:${css(renderer.colors[r.from])}">${esc(from.name)}</b> proposes an alliance`
        : r.kind === 'peace' ? `<b style="color:${css(renderer.colors[r.from])}">${esc(from.name)}</b> offers peace: ${peaceTermsFor(r, from)}`
        : r.kind === 'war' ? `Your ally <b style="color:${css(renderer.colors[r.from])}">${esc(from.name)}</b> calls you to war against <b style="color:${css(renderer.colors[r.target])}">${esc(g.players[r.target].name)}</b>`
        : `Your ally <b style="color:${css(renderer.colors[r.from])}">${esc(from.name)}</b> asks for 10% of your gold <span class="rq-amt">(${fmt(gold)})</span>`}</span></div>
        <div class="rq-btns"><button class="yes">${r.kind === 'ally' ? 'Accept' : r.kind === 'peace' ? 'Make peace' : r.kind === 'war' ? 'Join the war' : 'Send gold'}</button><button class="no">Decline</button></div><div class="rq-bar"></div>`;
      const answer = (accept) => {
        if (state.answered.has(r.id)) return;
        state.answered.add(r.id); // the request stays in the game until the server's turn arrives
        sendIntent({ t: 'answer', req: r.id, accept, ratio: accept && r.kind === 'war' ? state.ratio : 0 });
        el.classList.add(accept ? 'out-yes' : 'out-no');
        state.reqCards.delete(r.id);
        setTimeout(() => el.remove(), 260);
      };
      el.querySelector('.yes').onclick = () => answer(true);
      el.querySelector('.no').onclick = () => answer(false);
      box.prepend(el);
      state.reqCards.set(r.id, el);
    }
    setStyle(el.querySelector('.rq-bar'), 'width', pct(Math.max(0, 100 - ((g.tick - r.tick) / ALLY_REQUEST_TICKS) * 100)));
    const amt = el.querySelector('.rq-amt');
    if (amt) setText(amt, `(${fmt(Math.floor(myPlayer().gold * GOLD_REQUEST_SHARE))})`);
  }
  for (const [id, el] of state.reqCards) if (!live.has(id)) { el.classList.add('out-no'); setTimeout(() => el.remove(), 260); state.reqCards.delete(id); }
}

function renderBoard(rank) {
  const g = state.game, me = myPlayer();
  let rows = rank.slice(0, 12);
  if (me.alive && !rows.includes(me)) rows = [...rows, me];
  patch('lbBody', rows.map((p) => {
    const c = css(renderer.colors[p.id]);
    const ally = renderer.allies.has(p.id), war = g.atWarWith(state.me, p.id);
    return `<tr data-id="${p.id}" data-key="${p.id}" class="${p.id === state.me ? 'me' : ally ? 'ally' : ''}"><td>${rank.indexOf(p) + 1}</td><td><span class="swatch" style="background:${c}"></span>${ally ? '🤝 ' : war ? '⚔️ ' : g.atPeace(state.me, p.id) ? '🕊️ ' : ''}${esc(p.name)}</td><td>${((p.tiles / g.landTotal) * 100).toFixed(1)}%</td><td>${fmt(p.troops)}</td><td>${fmt(p.gold)}</td></tr>`;
  }).join(''));
}
$('lbBody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  const g = state.game;
  if (!tr || !g) return;
  const p = g.players[+tr.dataset.id];
  if (p && p.tiles) renderer.glideTo(p.sumX / p.tiles + 0.5, p.sumY / p.tiles + 0.5, Math.max(renderer.cam.z, Math.min(6, 140 / Math.sqrt(p.tiles + 1))));
});

function endScreen(won, eliminated) {
  const g = state.game, p = myPlayer();
  state.ended = true;
  closeCtx();
  const winner = g.players[g.winner];
  const killer = p.killedBy ? g.players[p.killedBy] : null;
  const card = $('modalCard');
  card.innerHTML = `
    <h2 class="result-title ${won ? 'win' : 'lose'}">${won ? 'VICTORY' : eliminated ? 'ELIMINATED' : 'DEFEAT'}</h2>
    <p class="result-sub">${won ? 'The world is yours, Commander.' : eliminated ? (killer ? `Your nation fell to ${esc(killer.name)}.` : 'Your nation has fallen.') : `${winner ? esc(winner.name) : 'Another nation'} won the war.`}</p>
    <div class="stats-grid">
      <div><b data-count="${Math.max(p.tiles, 0)}">0</b><span>Tiles held</span></div>
      <div><b>${Math.floor(g.tick / 600)}:${String(Math.floor(g.tick / 10) % 60).padStart(2, '0')}</b><span>Time</span></div>
    </div>
    <p class="result-flags ${won ? '' : 'muted'}" id="flagLine"></p>
    ${g.over ? '' : '<button class="mid-btn" id="specBtn">Keep watching</button>'}
    <button class="big-btn" id="menuBtn">Main menu</button>`;
  $('modal').classList.remove('hidden');
  for (const b of card.querySelectorAll('[data-count]')) countUp(b, +b.dataset.count, 1100);
  if (won) { confetti(innerWidth / 2, innerHeight * 0.3, 160, 1.4); setTimeout(() => confetti(innerWidth * 0.25, innerHeight * 0.5, 70), 350); setTimeout(() => confetti(innerWidth * 0.75, innerHeight * 0.5, 70), 600); }
  const fl = $('flagLine');
  if (won && acct.account && !state.winClaimed) {
    state.winClaimed = true;
    fl.textContent = 'Counting your win…';
    // the ticket request may still be on its way
    const claim = async () => {
      for (let i = 0; i < 20 && !state.ticket; i++) await new Promise((r) => setTimeout(r, 250));
      const d = await claimWin(state.ticket);
      fl.innerHTML = d && d.added ? `+${fmtFlags(d.added)} flags · you have ${fmtFlags(acct.account.flags)}` : esc((d && d.error) || 'This win could not be counted');
    };
    claim();
  } else if (won) fl.innerHTML = `<button class="link-btn" data-acct="signup">Create an account</button> to earn ${fmtFlags(WIN_FLAGS)} flags for every win`;
  else if (!acct.account) fl.innerHTML = `Win while logged in to earn ${fmtFlags(WIN_FLAGS)} flags`;
  else fl.textContent = '';
  $('menuBtn').onclick = () => leaveToMenu();
  const sb = $('specBtn');
  if (sb) sb.onclick = () => { state.spectating = true; state.ended = false; $('modal').classList.add('hidden'); };
}

// ------------------------------------------------------------------ tooltip & nuke info
// measuring forces a layout, so it is done only when the content changed
function placeAt(el, x, y, remeasure = true) {
  if (remeasure || !el._size) { const r = el.getBoundingClientRect(); el._size = [r.width, r.height]; }
  const [w, h] = el._size;
  setStyle(el, 'left', Math.max(8, Math.min(window.innerWidth - w - 8, x + 16)) + 'px');
  setStyle(el, 'top', Math.max(8, Math.min(window.innerHeight - h - 8, y + 16)) + 'px');
}
function nationTag(p) {
  if (p.id === state.me) return '<span class="tag ally" style="background:rgba(245,165,36,.2);color:#ffd27a">You</span>';
  if (renderer.allies.has(p.id)) return '<span class="tag ally">Ally</span>';
  if (p.human && !p.left) return '<small>Player</small>';
  return `<small>${DIFFICULTY[p.diff]?.name || ''} bot</small>`;
}
let tipKey = '';
function updateTooltip() {
  const g = state.game, t = state.hoverTile, tip = $('tooltip'), ni = $('nukeInfo');
  const { x, y } = state.mouse;
  if (state.build && (NUKES[state.build] || state.build === 'scatter') && t >= 0) {
    const me = myPlayer(), kind = state.build, R = NUKES[kind === 'scatter' ? 'hydrogen' : kind].radius, w = g.w;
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
      if (s.type !== 'sam' || s.owner === state.me || g.allied(s.owner, state.me)) continue;
      const dx = (s.tile % w) - cx, dy = Math.floor(s.tile / w) - cy, r = g.samRadius(s);
      if (dx * dx + dy * dy <= r * r) sams++;
    }
    const tgt = g.owner[t] ? g.players[g.owner[t]] : null;
    const cost = g.costFor(me, kind);
    const lf = g.launcherFor(me, t);
    let reach = 0;
    for (const s of me.s.silo) reach = Math.max(reach, g.siloRange(s));
    const allyTgt = tgt && g.allied(tgt.id, state.me);
    const warIn = tgt ? g.warWait(tgt.id, state.me) : 0, peaceTgt = tgt && g.atPeace(tgt.id, state.me);
    const betray = tgt && me.betray && me.betray.target === tgt.id && g.tick <= me.betray.until;
    const html = `<div class="title">☢ Launch ${UNITS_BUY[kind].name}</div>
      <div class="row2"><span>Cost</span><span class="${me.gold < cost ? 'warn' : ''}">${fmt(cost)} gold</span></div>
      <div class="row2"><span>Blast radius</span><span>${R} tiles (${tiles} enemy land)${kind === 'scatter' ? ' + 4 Atom Bombs around it' : ''}</span></div>
      <div class="row2"><span>Target</span><span>${tgt ? esc(tgt.name) : 'Unclaimed'}</span></div>
      <div class="row2"><span>Air defense</span><span class="${sams ? 'warn' : ''}">${sams ? sams + ' SAM' + (sams > 1 ? 's cover' : ' covers') + ' this target' : 'None'}</span></div>
      <div class="hint">${allyTgt ? '<span class="warn">This is your ally — declare war first</span>' : peaceTgt ? '<span class="warn">You are at peace — declare war first</span>' : warIn ? `<span class="warn">War with ${esc(tgt.name)} starts in ${Math.ceil(warIn / 10)}s</span>` : betray ? `<span class="warn">Betrayal! ${Math.round(BETRAYAL_LOSS * 100)}% of your troops will desert</span>` : lf.why === 'none' ? '<span class="warn">Build a Missile Launcher first</span>' : lf.why === 'range' ? '<span class="warn">Out of range — your launchers reach ' + reach + ' tiles</span>' : lf.why === 'reload' ? 'Launchers in range are reloading…' : `Click to launch · ${g.siloShotsLeft(lf.silo)} ready at the nearest launcher`}</div>`;
    const changed = html !== ni._html || ni.classList.contains('hidden');
    patch(ni, html);
    ni.classList.remove('hidden');
    tip.classList.add('hidden');
    placeAt(ni, x, y, changed);
    return;
  }
  ni.classList.add('hidden');
  if (t < 0 || !g || state.build || state.dragging || state.ctx || g.tick < g.spawnTicks) { tip.classList.add('hidden'); tipKey = ''; return; }
  const o = g.owner[t];
  if (!o) { tip.classList.add('hidden'); tipKey = ''; return; }
  const p = g.players[o];
  const s = structNear(t, o);
  const key = `${o}|${s ? s.tile + ':' + s.level : ''}|${g.tick}`;
  let changed = tip.classList.contains('hidden');
  if (key !== tipKey) {
    tipKey = key;
    changed = true;
    tip.innerHTML = `<div class="tt-head"><span class="swatch" style="background:${css(renderer.colors[o])}"></span>${esc(p.name)} ${nationTag(p)}</div>
      <div class="row2"><span>Troops</span><span>${fmt(p.troops)}</span></div>
      <div class="row2"><span>Land</span><span>${((p.tiles / g.landTotal) * 100).toFixed(2)}%</span></div>
      <div class="row2"><span>Gold</span><span>${fmt(p.gold)}</span></div>
      ${s ? `<div class="row2"><span>${BUILDINGS[s.type].name}</span><span>Level ${s.level}</span></div>` : ''}
      <div class="hint" style="color:#8a9ab0">${o === state.me ? (s ? 'Click to manage this building' : 'Right-click to build here') : 'Right-click for diplomacy'}</div>`;
  }
  tip.classList.remove('hidden');
  placeAt(tip, x, y, changed);
}

let toastTimer = 0;
// a ring where you tapped the map, so every press shows it registered
function tapFx(x, y, kind) {
  if (x == null || !state.game) return;
  const now = performance.now();
  if (now - (state.lastTapAt || 0) < 150) return;
  state.lastTapAt = now;
  const d = document.createElement('div');
  d.className = 'tapfx ' + kind;
  d.style.left = x + 'px'; d.style.top = y + 'px';
  $('hud').appendChild(d);
  d.addEventListener('animationend', () => d.remove());
  setTimeout(() => d.remove(), 900);
}
// "+12K" floating up from a stat that just jumped (trains, gifts, reinforcements)
function gainFx(id, amount) {
  const el = $(id), col = el.closest('.stat-col') || el.parentElement;
  replay(el, 'bump');
  const f = document.createElement('span');
  f.className = 'gain';
  f.textContent = '+' + fmt(amount);
  col.style.position = 'relative';
  col.appendChild(f);
  f.addEventListener('animationend', () => f.remove());
  setTimeout(() => f.remove(), 1600);
}
function toast(msg, bad = true) {
  const el = $('toast');
  const ok = bad === 'ok';
  if (ok) el.innerHTML = `<svg class="ok-check" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7 12.5l3.2 3.2L17 9"/></svg><span>${esc(msg)}</span>`;
  else el.textContent = msg;
  el.style.background = ok ? 'rgba(18,70,44,0.95)' : bad ? 'rgba(150,30,30,0.94)' : 'rgba(20,32,48,0.94)';
  el.classList.toggle('ok', ok);
  el.classList.add('show');
  replay(el, ok ? 'nudge' : bad ? 'shake' : 'nudge');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

// ------------------------------------------------------------------ context menu (diplomacy / buildings)
function openCtx(tile, sx, sy) {
  const g = state.game, p = myPlayer();
  if (!g || !p || tile < 0 || g.tick < g.spawnTicks || !p.alive) return closeCtx();
  const o = g.owner[tile];
  let c;
  if (o === state.me) {
    const s = structNear(tile, state.me);
    c = s ? { kind: 'struct', tile: s.tile } : { kind: 'land', tile };
  } else if (o) c = { kind: 'nation', id: o, tile };
  else if (g.type[tile]) c = { kind: 'wild', tile };
  else return closeCtx();
  state.ctx = { ...c, sx, sy };
  state.ctxConfirm = null;
  state.build = null;
  const el = $('ctxMenu');
  clearTimeout(ctxCloseTimer);
  el.classList.remove('closing');
  el._html = null;
  if (el.classList.contains('hidden') || state.ctxOpenTile !== tile) { el.classList.add('hidden'); state.ctxOpenTile = tile; }
  tapFx(sx, sy, 'menu');
  for (const b of $('buildBar').children) b.classList.remove('sel');
  renderCtx();
}
let ctxCloseTimer = 0;
function closeCtx() {
  state.ctx = null;
  state.ctxConfirm = null;
  state.ctxOpenTile = -1;
  const el = $('ctxMenu');
  if (el.classList.contains('hidden') || el.classList.contains('closing')) return;
  el.classList.add('closing');
  clearTimeout(ctxCloseTimer);
  ctxCloseTimer = setTimeout(() => { el.classList.add('hidden'); el.classList.remove('closing'); }, 130);
}
// two-step buttons (declare war, break alliance) stay armed for 4s across menu refreshes
function armed(act) { const c = state.ctxConfirm; return !!c && c.act === act && performance.now() - c.at < 4000; }
function renderCtx() {
  const g = state.game, p = myPlayer(), c = state.ctx, el = $('ctxMenu');
  if (!c || !g || !p) return closeCtx();
  let html = '';
  if (c.kind === 'nation') {
    const q = g.players[c.id];
    if (!q.alive) return closeCtx();
    const ally = g.allied(state.me, q.id);
    const asked = g.pendingRequest('ally', state.me, q.id);
    const theyAsked = g.pendingRequest('ally', q.id, state.me);
    const betray = p.betray && p.betray.target === q.id && g.tick <= p.betray.until;
    const warIn = ally ? 0 : g.warWait(state.me, q.id);
    const atWar = g.atWarWith(state.me, q.id), atPeace = g.atPeace(state.me, q.id);
    const callable = ally || atPeace ? [] : g.alliesOf(state.me).filter((id) => g.players[id].alive && !g.allied(id, q.id) && !g.atPeace(id, q.id));
    const fighting = atWar ? g.alliesOf(state.me).filter((id) => g.atWarWith(id, q.id)) : [];
    const callWait = Math.max(0, WAR_CALL_COOLDOWN - (g.tick - p.calledAt));
    const al = ally ? g.alliances.get(g.pairKey(state.me, q.id)) : null;
    const goldWait = al ? Math.max(0, GOLD_REQUEST_COOLDOWN - (g.tick - (al.goldAt[state.me] ?? -1e9))) : 0;
    const goldPending = g.pendingRequest('gold', state.me, q.id);
    const send = Math.floor(p.troops * state.ratio);
    html = `<div class="cm-head"><div class="nation-badge" style="background:${css(renderer.colors[q.id])}">${esc((q.name[0] || '?').toUpperCase())}</div>
      <div><div class="cm-title">${esc(q.name)} ${ally ? '<span class="tag ally">Ally</span>' : atWar ? '<span class="tag war">At war</span>' : atPeace ? '<span class="tag peace">Peace</span>' : ''}</div><div class="cm-sub">${q.human && !q.left ? 'Human player' : (DIFFICULTY[q.diff]?.name || '') + ' nation'} · ${q.s.city.length} cities</div></div></div>
      <div class="cm-stats"><div><b>${fmt(q.troops)}</b><span>Troops</span></div><div><b>${((q.tiles / g.landTotal) * 100).toFixed(1)}%</b><span>Land</span></div><div><b>${fmt(q.gold)}</b><span>Gold</span></div></div>
      <div class="cm-actions">`;
    if (!ally) {
      if (warIn) html += `<button class="cm-btn primary" disabled><span class="cm-ic">⏳</span>War starts in ${Math.ceil(warIn / 10)}s</button>`;
      else if (atPeace) html += armed('war') ? `<button class="cm-btn danger armed" data-act="war"><span class="cm-ic">⚠️</span>Click again: war in ${Math.round(WAR_DELAY / 10)}s</button>`
        : `<button class="cm-btn danger" data-act="war"><span class="cm-ic">⚔️</span>Declare war</button>`;
      else html += `<button class="cm-btn primary" data-act="attack"><span class="cm-ic">⚔️</span>${betray ? 'Betray &amp; attack' : 'Attack'}<span class="cm-r">${fmt(send)}</span></button>`;
      if (callable.length) html += `<button class="cm-btn war" data-act="callWar" ${callWait ? 'disabled' : ''}><span class="cm-ic">📣</span>${fighting.length ? 'Call allies again' : 'Call allies to war'}<span class="cm-r">${callWait ? Math.ceil(callWait / 10) + 's' : callable.length + (callable.length === 1 ? ' ally' : ' allies')}</span></button>`;
      if (atWar && !warIn) html += `<button class="cm-btn peace" data-act="peace"><span class="cm-ic">🕊️</span>Make peace…</button>`;
      if (theyAsked) html += `<button class="cm-btn ally" data-act="acceptAlly"><span class="cm-ic">🤝</span>Accept their alliance</button>`;
      else html += `<button class="cm-btn ally" data-act="ally" ${asked ? 'disabled' : ''}><span class="cm-ic">🤝</span>${asked ? 'Alliance requested…' : 'Request alliance'}</button>`;
    } else {
      html += `<button class="cm-btn" data-act="gold" ${goldWait || goldPending ? 'disabled' : ''}><span class="cm-ic">💰</span>Request 10% gold<span class="cm-r">${goldPending ? 'asked…' : goldWait ? Math.ceil(goldWait / 10) + 's' : '≈' + fmt(q.gold * GOLD_REQUEST_SHARE)}</span></button>`;
      html += armed('war') ? `<button class="cm-btn danger armed" data-act="war"><span class="cm-ic">⚠️</span>Click again: war in ${Math.round(WAR_DELAY / 10)}s</button>`
        : `<button class="cm-btn danger" data-act="war"><span class="cm-ic">⚔️</span>Declare war</button>`;
      html += armed('unally') ? `<button class="cm-btn danger armed" data-act="unally"><span class="cm-ic">⚠️</span>Click again to confirm</button>`
        : `<button class="cm-btn danger" data-act="unally"><span class="cm-ic">💔</span>Break alliance</button>`;
    }
    html += `<button class="cm-btn" data-act="view"><span class="cm-ic">🎯</span>Center view</button></div>`;
    if (ally) html += `<div class="cm-note">Allies can't attack each other. <b>Declare war</b> to end the alliance openly: everyone is told, and fighting starts ${Math.round(WAR_DELAY / 10)}s later with no penalty. If you <b>break the alliance</b> and attack within 30s instead, <b>${Math.round(BETRAYAL_LOSS * 100)}% of your troops desert to ${esc(q.name)}</b>.</div>`;
    else if (warIn) html += `<div class="cm-note warn">War has been declared. Neither side can attack until the countdown ends.</div>`;
    else if (fighting.length) html += `<div class="cm-note">Fighting with you: <b>${fighting.map((id) => esc(g.players[id].name)).join(', ')}</b>. The war lasts until you make peace.</div>`;
    else if (atWar) html += `<div class="cm-note">You are at war until one of you accepts a peace deal — or is wiped out and loses all its gold.</div>`;
    else if (atPeace) html += `<div class="cm-note">You signed a peace deal ${Math.floor((g.tick - g.peace.get(g.pairKey(state.me, q.id)).since) / 600)} min ago. Declaring war warns them ${Math.round(WAR_DELAY / 10)}s ahead.</div>`;
    else if (!ally && !betray) html += `<div class="cm-note">Attacking ${esc(q.name)} starts a war that lasts until a peace deal.</div>`;
    else if (betray) html += `<div class="cm-note warn">You broke your alliance ${Math.ceil((g.tick - (p.betray.until - 300)) / 10)}s ago. Attacking now hands ${Math.round(BETRAYAL_LOSS * 100)}% of your troops to them.</div>`;
  } else if (c.kind === 'struct') {
    const s = g.structs.get(c.tile);
    if (!s || s.owner !== state.me) return closeCtx();
    const B = BUILDINGS[s.type], cost = g.costFor(p, s.type), maxed = s.level >= MAX_LEVEL;
    let stats = '';
    if (s.type === 'city') stats = `+${fmt(CITY_TROOPS * s.level)} max troops`;
    else if (s.type === 'factory') {
      const net = g.railNetwork(state.me, s.tile).stations.length;
      stats = `+${fmt(FACTORY_GOLD * 10 * s.level)} gold/s · rail reach ${g.railReach(s)} · ${net} station${net === 1 ? '' : 's'} linked · trains pay ${fmt(TRAIN_GOLD + TRAIN_GOLD_LEVEL * (s.level - 1))}`;
    } else if (s.type === 'port') stats = `+${fmt(PORT_GOLD * 10 * s.level)} gold/s · trade ships ×${s.level}`;
    else if (s.type === 'defense') stats = `×${(3 + (s.level - 1) * 0.75).toFixed(2)} defence within ${g.defenseRadius(s)} tiles`;
    else if (s.type === 'sam') stats = `Range ${g.samRadius(s)} · ${s.level} missile${s.level > 1 ? 's' : ''} per 15s · ${g.samShotsLeft(s)} ready${s.cooldown > 0 ? ` · reload in ${Math.ceil(s.cooldown / 10)}s` : ''}`;
    else if (s.type === 'silo') stats = `Range ${g.siloRange(s)} · ${s.level} missile${s.level > 1 ? 's' : ''} per 15s · ${g.siloShotsLeft(s)} ready${s.cooldown > 0 ? ` · reload in ${Math.ceil(s.cooldown / 10)}s` : ''}`;
    if (s.type === 'silo' && !maxed) stats += `<br>Level ${s.level + 1}: range ${g.siloRange({ level: s.level + 1 })} · ${s.level + 1} missiles per 15s`;
    if (s.type === 'sam' && !maxed) stats += `<br>Level ${s.level + 1}: range ${g.samRadius({ level: s.level + 1 })} · ${s.level + 1} missiles per 15s`;
    const pips = Array.from({ length: MAX_LEVEL }, (_, i) => `<i class="${i < s.level ? 'on' : ''}"></i>`).join('');
    html = `<div class="cm-head"><img src="${iconDataURL(s.type, 64)}" width="36" height="36" alt=""><div><div class="cm-title">${B.name} · Level ${s.level}</div><div class="cm-sub">${esc(B.desc)}</div></div></div>
      <div class="lvl-pips">${pips}</div>
      <div class="cm-note" style="margin:0 0 10px">${stats}</div>
      <div class="cm-actions"><button class="cm-btn primary" style="background:rgba(245,165,36,.18)" data-act="upgrade" ${maxed || p.gold < cost ? 'disabled' : ''}><span class="cm-ic">⬆️</span>${maxed ? 'Max level' : 'Upgrade to level ' + (s.level + 1)}<span class="cm-r">${maxed ? '' : fmt(cost)}</span></button></div>
      <div class="cm-note">An upgrade costs the same as building another ${B.name.toLowerCase()}.</div>`;
  } else if (c.kind === 'land') {
    html = `<div class="cm-head"><div class="nation-badge" style="background:${css(renderer.colors[state.me])}">${esc((p.name[0] || '?').toUpperCase())}</div><div><div class="cm-title">Build here</div><div class="cm-sub">Your territory</div></div></div><div class="cm-build">`;
    for (const [id, B] of Object.entries(BUILDINGS)) {
      const err = g.canBuild(p, id, c.tile);
      html += `<button data-build="${id}" ${err ? `disabled title="${esc(err)}"` : ''}><img src="${iconDataURL(id, 56)}" alt="">${B.name.split(' ')[0]}<span class="c">${fmt(g.costFor(p, id))}</span></button>`;
    }
    html += '</div>';
  } else if (c.kind === 'wild') {
    html = `<div class="cm-head"><div><div class="cm-title">Unclaimed land</div><div class="cm-sub">No one owns this yet</div></div></div>
      <div class="cm-actions"><button class="cm-btn primary" data-act="attack"><span class="cm-ic">🚩</span>Expand here<span class="cm-r">${fmt(p.troops * state.ratio)}</span></button></div>`;
  }
  const opening = el.classList.contains('hidden');
  patch(el, html);
  if (opening) { el.classList.remove('hidden'); replay(el, 'opening'); }
  const r = { width: el.offsetWidth, height: el.offsetHeight }; // unaffected by the opening scale
  el.style.left = Math.max(8, Math.min(window.innerWidth - r.width - 8, c.sx + 12)) + 'px';
  el.style.top = Math.max(8, Math.min(window.innerHeight - r.height - 8, c.sy - 20)) + 'px';
}
$('ctxMenu').addEventListener('click', (e) => {
  const g = state.game, p = myPlayer(), c = state.ctx;
  if (!g || !c) return;
  const bb = e.target.closest('[data-build]');
  if (bb && !bb.disabled) { sendIntent({ t: 'build', kind: bb.dataset.build, tile: c.tile }); closeCtx(); return; }
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  if (act === 'attack') { doAttack(c.tile); closeCtx(); }
  else if (act === 'ally') { sendIntent({ t: 'ally', target: c.id }); toast(`Alliance request sent to ${g.players[c.id].name}`, false); setTimeout(renderCtx, 250); }
  else if (act === 'acceptAlly') { const r = g.pendingRequest('ally', c.id, state.me); if (r) sendIntent({ t: 'answer', req: r.id, accept: true }); closeCtx(); }
  else if (act === 'gold') { sendIntent({ t: 'gold', target: c.id }); toast(`Asked ${g.players[c.id].name} for gold`, false); setTimeout(renderCtx, 250); }
  else if (act === 'peace') openPeace(c.id);
  else if (act === 'callWar') { sendIntent({ t: 'callWar', target: c.id }); toast(`You called your allies to war against ${g.players[c.id].name}`, false); setTimeout(renderCtx, 250); }
  else if (act === 'war') {
    if (armed('war')) { sendIntent({ t: 'war', target: c.id }); closeCtx(); }
    else { state.ctxConfirm = { act: 'war', at: performance.now() }; renderCtx(); }
  } else if (act === 'unally') {
    if (armed('unally')) { sendIntent({ t: 'unally', target: c.id }); closeCtx(); }
    else { state.ctxConfirm = { act: 'unally', at: performance.now() }; renderCtx(); }
  } else if (act === 'view') { const q = g.players[c.id]; if (q.tiles) renderer.glideTo(q.sumX / q.tiles + 0.5, q.sumY / q.tiles + 0.5); closeCtx(); }
  else if (act === 'upgrade') {
    const err = g.canUpgrade(p, c.tile);
    if (err) toast(err); else sendIntent({ t: 'upgrade', tile: c.tile });
    setTimeout(renderCtx, 200);
  }
});
document.addEventListener('pointerdown', (e) => {
  if (state.ctx && !e.target.closest('#ctxMenu') && e.target !== canvas) closeCtx();
});

// ------------------------------------------------------------------ input
function doAttack(t) {
  const g = state.game, p = myPlayer();
  const o = g.owner[t];
  if (o && g.allied(state.me, o)) return toast(`${g.players[o].name} is your ally — declare war first`);
  if (o && g.atPeace(state.me, o)) return toast(`You're at peace with ${g.players[o].name} — declare war first`);
  if (o && g.warWait(state.me, o)) return toast(`War with ${g.players[o].name} starts in ${Math.ceil(g.warWait(state.me, o) / 10)}s`);
  if (p.troops * state.ratio < 1) return toast('Not enough troops');
  if (!g.bordersPlayer(p, o) && p.boats >= 3) return toast('Maximum 3 boats at sea');
  sendIntent({ t: 'attack', tile: t, ratio: state.ratio });
}

function clickTile(t, shift, sx, sy) {
  const g = state.game, p = myPlayer();
  if (!g || !p || t < 0) return;
  if (state.ctx) { closeCtx(); return; }
  if (g.type[t] || state.build || state.selectedShip != null) {
    const o = g.owner[t];
    tapFx(sx, sy, state.build ? (NUKES[state.build] || state.build === 'scatter' ? 'nuke' : 'build') : g.tick < g.spawnTicks ? 'build' : !g.type[t] ? 'menu' : o === state.me || (o && g.allied(state.me, o)) ? 'menu' : 'attack');
  }
  if (g.tick < g.spawnTicks) {
    if (!g.type[t]) return;
    if (g.owner[t] && g.owner[t] !== state.me) return toast('That land is already taken');
    sendIntent({ t: 'spawn', tile: t });
    return;
  }
  if (!p.alive) return;
  if (state.build) {
    const kind = state.build;
    if (NUKES[kind] || kind === 'scatter') {
      if (!p.s.silo.length) return toast('You need a Missile Launcher');
      if (p.gold < g.costFor(p, kind)) return toast('Not enough gold');
      const why = g.launcherFor(p, t).why;
      if (why === 'range') return toast('Out of range — build or upgrade a launcher closer to the target');
      if (why === 'reload') return toast('Missile launchers in range are reloading');
      if (g.owner[t] && g.allied(state.me, g.owner[t])) return toast("You can't nuke an ally");
      sendIntent({ t: 'nuke', kind, tile: t });
    } else if (kind === 'battleship') {
      if (!p.s.port.length) return toast('You need a Port first');
      if (p.gold < g.costFor(p, kind)) return toast('Not enough gold');
      sendIntent({ t: 'build', kind, tile: t });
    } else {
      const up = upgradeTarget();
      if (up) {
        const err = g.canUpgrade(p, up.tile);
        if (err) return toast(err);
        sendIntent({ t: 'upgrade', tile: up.tile });
      } else {
        const err = g.canBuild(p, kind, t);
        if (err) return toast(err);
        sendIntent({ t: 'build', kind, tile: t });
      }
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
  const o = g.owner[t];
  if (o === state.me) {
    if (structNear(t, state.me)) openCtx(t, sx, sy);
    return;
  }
  if (o && g.allied(state.me, o)) { openCtx(t, sx, sy); return; }
  doAttack(t);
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
let pinchDist = 0, downAt = null, dragVel = { x: 0, y: 0, t: 0 }, longPress = 0;
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  renderer.stopCamera();
  if (document.activeElement === chatInput) chatInput.blur();
  if (pointers.size === 1) {
    downAt = { x: e.clientX, y: e.clientY, button: e.button, time: performance.now() };
    state.dragging = false;
    dragVel = { x: 0, y: 0, t: performance.now() };
    clearTimeout(longPress);
    if (e.pointerType !== 'mouse') {
      longPress = setTimeout(() => {
        if (downAt && !state.dragging && pointers.size === 1) { openCtx(renderer.tileAt(downAt.x, downAt.y), downAt.x, downAt.y); downAt = null; }
      }, 520);
    }
  }
  if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinchDist = Math.hypot(a.x - b.x, a.y - b.y); downAt = null; clearTimeout(longPress); }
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
  if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > (e.pointerType === 'mouse' ? 6 : 12)) { state.dragging = true; clearTimeout(longPress); }
  if (state.dragging) {
    renderer.pan(dx, dy);
    if (state.ctx) closeCtx();
    const tnow = performance.now(), ddt = Math.max(1, tnow - dragVel.t);
    const k = Math.min(1, ddt / 60);
    dragVel = { x: dragVel.x * (1 - k) + (dx / ddt) * 1000 * k, y: dragVel.y * (1 - k) + (dy / ddt) * 1000 * k, t: tnow };
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
});
const endPointer = (e) => {
  const had = pointers.delete(e.pointerId);
  clearTimeout(longPress);
  if (!had) return;
  if (downAt && !state.dragging && pointers.size === 0 && state.mode === 'game') {
    const t = renderer.tileAt(e.clientX, e.clientY);
    if (downAt.button === 2) {
      if (state.build || state.selectedShip != null) cancelModes();
      else openCtx(t, e.clientX, e.clientY);
    } else clickTile(t, e.shiftKey, e.clientX, e.clientY);
  }
  if (state.dragging && pointers.size === 0 && performance.now() - dragVel.t < 80 && Math.hypot(dragVel.x, dragVel.y) > 150) renderer.vel = { x: dragVel.x, y: dragVel.y };
  if (pointers.size === 0) { downAt = null; setTimeout(() => (state.dragging = false), 0); }
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); downAt = null; clearTimeout(longPress); });
canvas.addEventListener('pointerleave', () => { state.hoverTile = -1; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (state.ctx) closeCtx();
  renderer.smoothZoom(e.clientX, e.clientY, Math.exp(-Math.max(-300, Math.min(300, e.deltaY)) * 0.0022));
}, { passive: false });

// minimap: click / drag to move the camera
const mini = $('minimap');
mini.width = 420; mini.height = 210;
const miniMove = (e) => {
  if (!renderer.map) return;
  const r = mini.getBoundingClientRect();
  renderer.glideTo(((e.clientX - r.left) / r.width) * renderer.map.w, ((e.clientY - r.top) / r.height) * renderer.map.h);
};
mini.addEventListener('pointerdown', (e) => { mini.setPointerCapture(e.pointerId); miniMove(e); });
mini.addEventListener('pointermove', (e) => { if (e.buttons) miniMove(e); });

function cancelModes() {
  if (state.build) selectBuild(state.build);
  state.selectedShip = null; renderer.selected = null;
  closeCtx();
}

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'Enter' && state.net && state.mode !== 'menu') { e.preventDefault(); chatInput.focus(); return; }
  if (state.mode !== 'game') return;
  const k = e.key.toLowerCase();
  if (state.peaceUI && k === 'escape') { e.preventDefault(); closePeace(); return; }
  if (state.paused) {
    if (k === 'p' || (k === 'escape' && $('help').classList.contains('hidden'))) { e.preventDefault(); setPaused(false); }
    else if (k === 'escape') $('help').classList.add('hidden');
    return; // the game ignores other keys while paused
  }
  if (k === 'p' && canPause()) { e.preventDefault(); setPaused(true); return; }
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
  $('btnBoard').classList.toggle('on', !$('leaderboard').classList.contains('hidden'));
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
// ------------------------------------------------------------------ pause (singleplayer)
function canPause() {
  const g = state.game;
  return !!(g && state.local && state.mode === 'game' && !g.over && !state.ended);
}
function setPaused(on) {
  on = !!on && canPause();
  state.paused = on;
  $('btnPause').classList.toggle('on', on);
  $('pauseScreen').classList.toggle('hidden', !on);
  if (!on) return;
  cancelModes();
  const g = state.game, p = myPlayer();
  const inSpawn = g.tick < g.spawnTicks;
  const secs = Math.max(0, Math.ceil(((inSpawn ? g.spawnTicks : g.maxTicks) - g.tick) / 10));
  $('pauseTime').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  $('pauseTime').nextElementSibling.textContent = inSpawn ? 'To spawn' : 'Time left';
  const share = p ? (Math.max(0, p.tiles) / g.landTotal) * 100 : 0;
  $('pauseLand').textContent = share.toFixed(share < 10 ? 2 : 1) + '%';
  $('pauseNations').textContent = g.players.filter((q) => q && q.alive && q.tiles > 0).length || g.players.filter((q) => q && q.alive).length;
  $('pauseSub').textContent = inSpawn ? 'Take your time choosing where to start.' : 'The world is waiting for your orders, Commander.';
  $('pauseResume').focus({ preventScroll: true });
}
$('btnPause').onclick = () => setPaused(!state.paused);
$('pauseResume').onclick = () => setPaused(false);
$('pauseHelp').onclick = () => $('help').classList.remove('hidden');
$('pauseLeave').onclick = () => { if (confirm('Leave this game?')) leaveToMenu(); };
// switching tabs or apps pauses a singleplayer game instead of letting it run on
document.addEventListener('visibilitychange', () => { if (document.hidden && canPause()) setPaused(true); });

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
  renderBar();
  loadAccount();
  const room = new URLSearchParams(location.search).get('room');
  if (room && /^[A-Za-z0-9]{4,12}$/.test(room)) {
    $('codeInput').value = room.toUpperCase();
    document.querySelector('.tab[data-tab="multi"]').click();
    joinRoom(room.toUpperCase());
  }
  requestAnimationFrame(frame);
})();

acct.onChange = () => renderBar();

// debugging handle
window.__tc = { state, renderer };


// ------------------------------------------------------------------ homepage
// A bot-only match plays behind the homepage and lobby, fast-forwarded at first so
// the map is already full of nations when the page appears.
let attract = null, attractAcc = 0, attractWarm = 0, tickerAt = 0, tickerSeen = 0;
function startAttract() {
  if (!state.map) return;
  attract = new Game(state.map, { seed: (Math.random() * 4294967295) >>> 0, humans: [], nations: 70, difficulty: 'hard', duration: 30, spawnSeconds: 1 });
  attractWarm = 450; attractAcc = 0; tickerSeen = 0;
  renderer.setGame(attract, 0);
  renderer.allies = new Set();
  renderer.setWarSet([]);
}
function stepAttract(dt) {
  if (!attract || renderer.game !== attract) startAttract();
  if (!attract) return;
  const g = attract;
  if (attractWarm > 0) {
    const n = Math.min(18, attractWarm);
    for (let i = 0; i < n; i++) g.step();
    attractWarm -= n;
    renderer.tickSpan = TICK_MS; renderer.alpha = 1;
  } else {
    attractAcc += dt * 1.5;
    let k = 0;
    while (attractAcc >= TICK_MS && k < 4) { g.step(); attractAcc -= TICK_MS; k++; }
    renderer.tickSpan = TICK_MS / 1.5;
    renderer.alpha = attractAcc / TICK_MS;
  }
  if (g.over || g.tick > g.maxTicks - 20) { attract = null; return; }
  // headline ticker: the latest war, peace or fall in the background match
  const now = performance.now();
  if (now - tickerAt > 2600 && state.mode === 'menu') {
    tickerAt = now;
    const ev = g.events;
    for (let i = ev.length - 1; i >= Math.max(0, ev.length - 30); i--) {
      const e = ev[i];
      if (e.tick <= tickerSeen || !/^(war|peace|elim|nuke|loot|ally)$/.test(e.kind)) continue;
      tickerSeen = e.tick;
      const icon = { war: '⚔️', peace: '🕊️', elim: '💀', nuke: '☢️', loot: '💰', ally: '🤝' }[e.kind];
      const t = $('homeTicker');
      t.innerHTML = `<span class="tk-ic">${icon}</span><span class="tk-txt">${esc(e.text).split(' ').map((w, j) => `<i style="animation-delay:${j * 45}ms">${w}&nbsp;</i>`).join('')}</span>`;
      replay(t, 'tk-in');
      break;
    }
  }
}

// logo: letters drop in one by one, then WAR keeps a slow shimmer
for (const el of document.querySelectorAll('#menu .lg-terra')) el.innerHTML = [...el.textContent].map((c, i) => `<i style="--i:${i}">${c}</i>`).join('');
// numbers count up when the homepage appears
function countUp(el, to, ms = 900, f = (v) => fmt(v)) {
  const t0 = performance.now();
  const tick = (now) => {
    const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    el.textContent = to < 1000 ? String(Math.round(to * e)) : f(to * e);
    if (k < 1) requestAnimationFrame(tick); else replay(el, 'num-pop');
  };
  requestAnimationFrame(tick);
}
for (const b of document.querySelectorAll('.home-stats [data-count]')) setTimeout(() => countUp(b, +b.dataset.count, 1000), 500);
// feature cards tilt toward the pointer, with a moving glare
for (const card of document.querySelectorAll('.feat')) {
  card.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const r = card.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    card.style.setProperty('--rx', ((0.5 - y) * 14).toFixed(2) + 'deg');
    card.style.setProperty('--ry', ((x - 0.5) * 16).toFixed(2) + 'deg');
    card.style.setProperty('--gx', (x * 100).toFixed(1) + '%');
    card.style.setProperty('--gy', (y * 100).toFixed(1) + '%');
    card.classList.add('tilting');
  });
  card.addEventListener('pointerleave', () => { card.classList.remove('tilting'); card.style.setProperty('--rx', '0deg'); card.style.setProperty('--ry', '0deg'); });
}
$('homeHelp').onclick = () => $('help').classList.remove('hidden');
// name field: a clear button that dissolves the text away
const nameClear = $('nameClear');
const syncClear = () => nameClear.classList.toggle('on', !!nameInput.value);
nameInput.addEventListener('input', syncClear);
syncClear();
nameClear.onclick = () => {
  const wrap = nameInput.parentElement;
  if (wrap.classList.contains('dissolving') || !nameInput.value) return;
  const ghost = document.createElement('span');
  ghost.className = 'dissolve';
  ghost.innerHTML = [...nameInput.value].map((c, i) => `<i style="--i:${i}">${c === ' ' ? '&nbsp;' : esc(c)}</i>`).join('');
  wrap.appendChild(ghost);
  wrap.classList.add('dissolving');
  nameInput.value = '';
  syncClear();
  setTimeout(() => { ghost.remove(); wrap.classList.remove('dissolving'); nameInput.focus(); localStorage.removeItem('tc_name'); }, 650);
};

// ------------------------------------------------------------------ celebrations
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
function confetti(x, y, n = 80, spread = 1) {
  if (reduceMotion.matches) return;
  const colors = ['#ffcf6b', '#ff6a55', '#7dff9e', '#8fd0ff', '#ffffff', '#c58bff', '#ffa630'];
  for (let i = 0; i < n; i++) {
    const d = document.createElement('i');
    d.className = 'confetti' + (i % 3 === 0 ? ' round' : '');
    d.style.background = colors[i % colors.length];
    d.style.left = x + 'px'; d.style.top = y + 'px';
    const ang = Math.random() * Math.PI * 2, v = (90 + Math.random() * 260) * spread;
    const dx = Math.cos(ang) * v, dy = Math.sin(ang) * v * 0.7 - 160 * spread;
    document.body.appendChild(d);
    const a = d.animate([
      { transform: 'translate(-50%,-50%) rotate(0deg) scale(0.6)', opacity: 1 },
      { transform: `translate(calc(${dx}px - 50%), calc(${dy}px - 50%)) rotate(${Math.random() * 540}deg) scale(1)`, opacity: 1, offset: 0.4 },
      { transform: `translate(calc(${dx * 1.25}px - 50%), calc(${dy + 380 + Math.random() * 200}px - 50%)) rotate(${Math.random() * 1440}deg) scale(0.9)`, opacity: 0 },
    ], { duration: 1500 + Math.random() * 900, easing: 'cubic-bezier(.12,.65,.35,1)' });
    a.onfinish = () => d.remove();
  }
}
function statPos(id) { const r = $(id).getBoundingClientRect(); return [r.left + r.width / 2, r.top]; }
function celebrate(e) {
  const g = state.game, other = e.pids.find((id) => id && id !== state.me), name = other ? g.players[other]?.name : '';
  if (e.kind === 'ally') toast(`Alliance formed with ${name}`, 'ok');
  else if (e.kind === 'peace') {
    toast(`Peace signed with ${name}`, 'ok');
    if (/paid/.test(e.text) && new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} paid`).test(e.text)) { const [x, y] = statPos('goldTxt'); confetti(x, y, 45, 0.7); }
  } else if (e.kind === 'loot' && e.pids[0] === state.me) {
    toast(`You wiped out ${name} and seized all their gold!`, 'ok');
    const [x, y] = statPos('goldTxt'); confetti(x, y, 90, 1);
  } else if (e.kind === 'warJoin' && e.pids[1] === state.me && e.pids[0] !== state.me) toast(`${g.players[e.pids[0]].name} joined your war`, 'ok');
}
