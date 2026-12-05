// Cloudflare Worker: serves the static game and hosts multiplayer rooms.
// Multiplayer is lockstep: the room (a Durable Object) only collects player
// intents and broadcasts them as numbered turns every 100ms. Every client runs
// the same deterministic simulation (public/js/engine).
import { DurableObject } from 'cloudflare:workers';
import { ASSETS, BUILD_ID } from './assets.gen.js';
import { Accounts } from './accounts.js';
import { cleanText, isProfane } from '../public/js/profanity.js';
export { Accounts };

const TICK_MS = 100;
const MAX_PLAYERS = 16;
const MIN_PLAYERS = 2;          // a match never starts with fewer humans than this
const PUBLIC_COUNTDOWN = 20000; // public lobby countdown once enough players joined
const CODE_RE = /^[A-Z0-9]{4,12}$/;

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  const b = crypto.getRandomValues(new Uint8Array(5));
  for (const v of b) s += chars[v % chars.length];
  return s;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/api/ws') {
      const code = (url.searchParams.get('room') || '').toUpperCase();
      if (!CODE_RE.test(code)) return json({ error: 'bad room code' }, 400);
      if (req.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected websocket' }, 426);
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      return stub.fetch(req);
    }
    if (url.pathname === '/api/quick') {
      // One matchmaker hands out the public lobby that is currently filling up.
      const mm = env.MATCH.get(env.MATCH.idFromName('main'));
      return json({ room: await mm.current() });
    }
    if (url.pathname === '/api/new') return json({ room: randomCode() });
    if (url.pathname === '/api/leaderboard') return json(await accounts(env).call('leaderboard', {}));
    const am = url.pathname.match(/^\/api\/account\/(\w+)$/);
    if (am) {
      if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
      let body = {};
      try { const t = await req.text(); if (t.length > 40000) return json({ error: 'Too large' }, 413); body = t ? JSON.parse(t) : {}; } catch { return json({ error: 'Bad request' }, 400); }
      if (!body || typeof body !== 'object') body = {};
      const auth = req.headers.get('authorization') || '';
      if (auth.startsWith('Bearer ')) body.token = auth.slice(7);
      if (['leaderboard', 'profile'].includes(am[1])) return json({ error: 'Not found' }, 404);
      const r = await accounts(env).call(am[1], body);
      return json(r, r.error ? 400 : 200);
    }
    return serveAsset(req, url);
  },
};

const accounts = (env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('main'));

const decoded = new Map();
function serveAsset(req, url) {
  let p = url.pathname;
  if (p.endsWith('/')) p += 'index.html';
  const a = ASSETS[p];
  if (!a) return new Response('Not found', { status: 404 });
  const etag = `"${a.etag || BUILD_ID}"`;
  const headers = {
    'content-type': a.type,
    etag,
    'cache-control': p.endsWith('.html') ? 'no-cache' : 'public, max-age=600, must-revalidate',
    'x-content-type-options': 'nosniff',
  };
  if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  let body = a.text;
  if (body === undefined) {
    body = decoded.get(p);
    if (!body) {
      const bin = atob(a.b64);
      body = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) body[i] = bin.charCodeAt(i);
      decoded.set(p, body);
    }
  }
  return new Response(body, { headers });
}

// Tracks the public lobby currently accepting players.
export class Matchmaker extends DurableObject {
  async current() {
    let code = await this.ctx.storage.get('code');
    if (!code) {
      code = 'P' + Date.now().toString().slice(-10) + Math.floor(Math.random() * 10);
      await this.ctx.storage.put('code', code);
    }
    return code;
  }
  async closed(code) {
    if ((await this.ctx.storage.get('code')) === code) await this.ctx.storage.delete('code');
  }
}

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.reset();
  }

  // Drop connections that went silent (closed tabs whose close event never arrived).
  sweep() {
    const now = Date.now();
    for (const c of [...this.conns]) {
      if (now - c.seen > 20000) { try { c.ws.close(4001, 'timeout'); } catch {} this.onClose(c); }
    }
    if (!this.conns.size) { clearInterval(this.sweeper); this.sweeper = null; }
  }

  reset() {
    if (this.interval) clearInterval(this.interval);
    if (this.startTimer) clearTimeout(this.startTimer);
    this.interval = null;
    this.startTimer = null;
    this.code = null;
    this.isPublic = false;
    this.startAt = 0;
    this.phase = 'lobby';
    this.players = []; // { name, token, ws }
    this.spectators = new Set();
    this.settings = { nations: 40, difficulty: 'medium', duration: 30 };
    this.cfg = null;
    this.turn = 0;
    this.log = []; // [turn, intents]
    this.pending = [];
    this.idleSince = 0;
    this.conns = this.conns || new Set();
  }

  async fetch(req) {
    const url = new URL(req.url);
    const code = (url.searchParams.get('room') || '').toUpperCase();
    if (!this.code) {
      this.code = code;
      this.isPublic = code.startsWith('P') && /^P\d+$/.test(code);
      if (this.isPublic) this.settings = { nations: 50, difficulty: 'medium', duration: 30 };
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const conn = { ws: server, player: null, rate: 0, rateAt: 0, seen: Date.now(), chatAt: 0 };
    this.conns.add(conn);
    if (!this.sweeper) this.sweeper = setInterval(() => this.sweep(), 5000);
    server.addEventListener('message', (e) => this.onMessage(conn, e.data));
    const close = () => this.onClose(conn);
    server.addEventListener('close', close);
    server.addEventListener('error', close);
    return new Response(null, { status: 101, webSocket: client });
  }

  send(ws, msg) {
    try { ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); } catch {}
  }

  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const p of this.players) if (p.ws) this.send(p.ws, s);
    for (const c of this.spectators) this.send(c.ws, s);
  }

  hostIndex() { return this.players.findIndex((p) => p.ws); }
  online() { return this.players.filter((p) => p.ws).length; }

  // Public lobbies count down only while at least MIN_PLAYERS are connected.
  updateCountdown() {
    if (!this.isPublic || this.phase !== 'lobby') return;
    const n = this.online();
    if (n >= MIN_PLAYERS && !this.startTimer) {
      this.startAt = Date.now() + PUBLIC_COUNTDOWN;
      this.startTimer = setTimeout(() => this.startGame(), PUBLIC_COUNTDOWN);
    } else if (n < MIN_PLAYERS && this.startTimer) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
      this.startAt = 0;
    }
    if (n >= MAX_PLAYERS && this.startTimer && this.startAt - Date.now() > 3000) {
      clearTimeout(this.startTimer);
      this.startAt = Date.now() + 3000;
      this.startTimer = setTimeout(() => this.startGame(), 3000);
    }
  }

  closeMatchmaking() {
    if (!this.isPublic) return;
    try { this.env.MATCH.get(this.env.MATCH.idFromName('main')).closed(this.code); } catch {}
  }

  lobbyState() {
    return {
      t: 'lobby', code: this.code, public: this.isPublic, startAt: this.startTimer ? this.startAt : 0, minPlayers: MIN_PLAYERS, settings: this.settings,
      players: this.players.map((p) => ({ name: p.name, online: !!p.ws })), host: this.hostIndex(), now: Date.now(),
    };
  }

  sendLobby() {
    const st = this.lobbyState();
    this.players.forEach((p, i) => p.ws && this.send(p.ws, { ...st, you: i }));
  }

  onMessage(conn, data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    conn.seen = Date.now();
    if (m.t === 'hello') return void this.onHello(conn, m);
    if (m.t === 'ping') return this.send(conn.ws, { t: 'pong', c: m.c });
    const p = conn.player;
    if (!p) return;
    const idx = this.players.indexOf(p);
    if (m.t === 'chat') {
      const now = Date.now();
      if (now - conn.chatAt < 700) return;
      conn.chatAt = now;
      const text = cleanText(String(m.text || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 140));
      if (!text) return;
      return this.broadcast({ t: 'chat', from: p.name, pid: idx + 1, text, at: now });
    }
    if (m.t === 'settings' && this.phase === 'lobby' && !this.isPublic && idx === this.hostIndex()) {
      const s = m.settings || {};
      if ([10, 20, 30, 40, 50, 60, 80, 100, 140].includes(s.nations)) this.settings.nations = s.nations;
      if (['easy', 'medium', 'hard', 'insane'].includes(s.difficulty)) this.settings.difficulty = s.difficulty;
      if ([10, 20, 30, 45, 60].includes(s.duration)) this.settings.duration = s.duration;
      this.sendLobby();
    } else if (m.t === 'start' && this.phase === 'lobby' && !this.isPublic && idx === this.hostIndex()) {
      if (this.online() < MIN_PLAYERS) return this.send(conn.ws, { t: 'notice', text: `At least ${MIN_PLAYERS} players are needed to start` });
      this.startGame();
    } else if (m.t === 'intent' && this.phase === 'game') {
      const now = Date.now();
      if (now - conn.rateAt > 1000) { conn.rateAt = now; conn.rate = 0; }
      if (++conn.rate > 25) return;
      const i = m.i;
      if (!i || typeof i !== 'object' || JSON.stringify(i).length > 200) return;
      this.pending.push([idx + 1, i]);
    }
  }

  async onHello(conn, m) {
    let name = String(m.name || 'Player').replace(/[^\p{L}\p{N} _.\-]/gu, '').slice(0, 20) || 'Player';
    if (isProfane(name)) name = 'Commander';
    const token = String(m.token || '').slice(0, 40);
    // a logged-in player plays under their account: name, unlocks, colour and image
    // come from the account, never from what the client says about itself
    let prof = null;
    if (typeof m.account === 'string' && m.account) {
      try { const r = await accounts(this.env).call('profile', { token: m.account }); if (r.ok) prof = r; } catch {}
    }
    if (prof) name = prof.name;
    let p = token && this.players.find((x) => x.token === token);
    if (p) {
      if (p.ws && p.ws !== conn.ws) try { p.ws.close(4000, 'replaced'); } catch {}
      p.ws = conn.ws;
      conn.player = p;
      if (this.phase === 'lobby') { p.name = name; p.prof = prof; }
    } else if (this.phase === 'lobby' && this.players.length < MAX_PLAYERS) {
      p = { name, token, ws: conn.ws, prof };
      this.players.push(p);
      conn.player = p;
    } else {
      this.spectators.add(conn);
    }
    if (this.phase === 'lobby') {
      if (!conn.player) return this.send(conn.ws, { t: 'error', error: 'Room is full' });
      this.updateCountdown();
      this.sendLobby();
      if (this.isPublic && this.players.length >= MAX_PLAYERS) this.closeMatchmaking();
    } else {
      // (re)join a running game: send config and every turn so far
      const you = conn.player ? this.players.indexOf(conn.player) + 1 : 0;
      this.send(conn.ws, { t: 'start', cfg: this.cfg, you, code: this.code });
      this.send(conn.ws, { t: 'catchup', turn: this.turn, log: this.log });
    }
  }

  onClose(conn) {
    if (!this.conns.has(conn)) return;
    this.conns.delete(conn);
    this.spectators.delete(conn);
    const p = conn.player;
    if (p && p.ws === conn.ws) {
      p.ws = null;
      if (this.phase === 'lobby') {
        if (!p.token || this.isPublic) this.players.splice(this.players.indexOf(p), 1);
        this.updateCountdown();
        this.sendLobby();
      }
    }
    this.checkIdle();
  }

  checkIdle() {
    const anyone = this.players.some((p) => p.ws) || this.spectators.size > 0;
    if (!anyone) {
      if (this.phase === 'lobby' && this.players.length === 0 && !this.isPublic) this.reset();
      if (this.phase === 'game') this.idleSince = this.idleSince || Date.now();
    } else this.idleSince = 0;
  }

  startGame() {
    if (this.phase !== 'lobby') return;
    if (this.startTimer) { clearTimeout(this.startTimer); this.startTimer = null; }
    // drop players who left before the start; never start with fewer than MIN_PLAYERS
    if (this.online() < MIN_PLAYERS) { this.startAt = 0; this.sendLobby(); return; }
    this.players = this.players.filter((p) => p.ws);
    this.closeMatchmaking();
    this.phase = 'game';
    this.cfg = {
      seed: (crypto.getRandomValues(new Uint32Array(1))[0] >>> 0) || 1,
      humans: this.players.map((p) => ({ name: p.name, perks: p.prof ? p.prof.perks : [], color: p.prof ? p.prof.color : null, image: p.prof ? p.prof.image : null })),
      nations: this.settings.nations,
      difficulty: this.settings.difficulty,
      duration: this.settings.duration,
      spawnSeconds: 15,
      multiplayer: true,
    };
    this.players.forEach((p, i) => this.send(p.ws, { t: 'start', cfg: this.cfg, you: i + 1, code: this.code }));
    this.turn = 0;
    this.maxTurn = (this.cfg.duration * 60 + this.cfg.spawnSeconds + 120) * (1000 / TICK_MS);
    this.interval = setInterval(() => this.tick(), TICK_MS);
  }

  tick() {
    this.turn++;
    const intents = this.pending;
    this.pending = [];
    if (intents.length) this.log.push([this.turn, intents]);
    this.broadcast({ t: 'turn', n: this.turn, i: intents });
    if (this.turn % 50 === 0) this.checkIdle();
    if (this.turn > this.maxTurn || (this.idleSince && Date.now() - this.idleSince > 60000)) {
      for (const p of this.players) if (p.ws) try { p.ws.close(1000, 'game over'); } catch {}
      for (const c of this.spectators) try { c.ws.close(1000, 'game over'); } catch {}
      this.reset();
    }
  }
}
