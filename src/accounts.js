// Player accounts: username + password, flags (the account currency), unlocks,
// nation colour, custom image and the global leaderboard. One Durable Object holds
// every account in its SQLite storage, so lookups and purchases are atomic.
import { DurableObject } from 'cloudflare:workers';
import { PERKS, COLORS, WIN_FLAGS, IMAGE_MAX } from '../public/js/shop.js';
import { isProfane } from '../public/js/profanity.js';

// Promo codes, server-side only so they never appear in the game's public files.
const CODES = { lthalkin: 2000000 };
const PBKDF2_ITERATIONS = 20000;
const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const MIN_WIN_MS = 90 * 1000;       // a win claimed sooner than this after the game started is refused
const MAX_GAME_MS = 4 * 3600 * 1000;

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, key, 256));
}
async function sha256(s) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))); }
function sameString(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export class Accounts extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, lname TEXT NOT NULL UNIQUE,
      salt TEXT NOT NULL, hash TEXT NOT NULL, flags INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0,
      games INTEGER NOT NULL DEFAULT 0, perks TEXT NOT NULL DEFAULT '[]', colors TEXT NOT NULL DEFAULT '["red"]',
      color TEXT NOT NULL DEFAULT 'red', image TEXT, codes TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS users_rank ON users (wins DESC, flags DESC)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS sessions (th TEXT PRIMARY KEY, uid INTEGER NOT NULL, created INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, uid INTEGER NOT NULL, created INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)');
    this.failures = new Map(); // lname -> { n, at }
    this.board = null;
  }

  // every public method answers { ok, ... } or { error } so the worker can pass it on
  async call(method, args) {
    try {
      if (!['signup', 'login', 'me', 'logout', 'unlock', 'setColor', 'setImage', 'redeem', 'startGame', 'claimWin', 'leaderboard', 'profile'].includes(method)) fail('Unknown request');
      return { ok: true, ...(await this[method](args || {})) };
    } catch (e) {
      if (e instanceof UserError) return { error: e.message };
      console.error(e);
      return { error: 'Something went wrong' };
    }
  }

  view(u) {
    return {
      account: {
        name: u.name, flags: u.flags, wins: u.wins, games: u.games,
        perks: JSON.parse(u.perks), colors: JSON.parse(u.colors), color: u.color,
        image: u.image || null, codes: JSON.parse(u.codes),
      },
    };
  }

  row(uid) { return this.sql.exec('SELECT * FROM users WHERE id = ?', uid).toArray()[0]; }

  async auth(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) fail('Please log in again');
    const s = this.sql.exec('SELECT uid FROM sessions WHERE th = ?', await sha256(token)).toArray()[0];
    const u = s && this.row(s.uid);
    if (!u) fail('Please log in again');
    return u;
  }

  async newSession(uid) {
    const token = randomHex(24);
    this.sql.exec('INSERT INTO sessions (th, uid, created) VALUES (?, ?, ?)', await sha256(token), uid, Date.now());
    return token;
  }

  async signup({ name, password }) {
    name = String(name || '').trim();
    if (!NAME_RE.test(name)) fail('Usernames are 3–16 letters, numbers or _');
    if (isProfane(name)) fail('That username is not allowed');
    if (typeof password !== 'string' || password.length < 6) fail('Passwords need at least 6 characters');
    if (password.length > 72) fail('That password is too long');
    const lname = name.toLowerCase();
    if (this.sql.exec('SELECT id FROM users WHERE lname = ?', lname).toArray().length) fail('That username is taken');
    const salt = randomHex(16);
    const hash = await hashPassword(password, salt);
    // re-check: another signup for the same name may have finished while hashing
    if (this.sql.exec('SELECT id FROM users WHERE lname = ?', lname).toArray().length) fail('That username is taken');
    this.sql.exec('INSERT INTO users (name, lname, salt, hash, created) VALUES (?, ?, ?, ?, ?)', name, lname, salt, hash, Date.now());
    const u = this.sql.exec('SELECT * FROM users WHERE lname = ?', lname).toArray()[0];
    this.board = null;
    return { token: await this.newSession(u.id), ...this.view(u) };
  }

  async login({ name, password }) {
    const lname = String(name || '').trim().toLowerCase();
    const f = this.failures.get(lname);
    if (f && f.n >= 8 && Date.now() - f.at < 10 * 60 * 1000) fail('Too many wrong passwords. Try again in 10 minutes');
    const u = this.sql.exec('SELECT * FROM users WHERE lname = ?', lname).toArray()[0];
    const ok = u && typeof password === 'string' && sameString(await hashPassword(password, u.salt), u.hash);
    if (!ok) {
      const g = f && Date.now() - f.at < 10 * 60 * 1000 ? f : { n: 0, at: Date.now() };
      g.n++; this.failures.set(lname, g);
      fail('Wrong username or password');
    }
    this.failures.delete(lname);
    return { token: await this.newSession(u.id), ...this.view(u) };
  }

  async me({ token }) { return this.view(await this.auth(token)); }

  async logout({ token }) {
    if (typeof token === 'string') this.sql.exec('DELETE FROM sessions WHERE th = ?', await sha256(token));
    return {};
  }

  async unlock({ token, kind, id }) {
    const u = await this.auth(token);
    if (kind === 'perk') {
      const item = PERKS[id];
      if (!item) fail('Unknown item');
      const perks = JSON.parse(u.perks);
      if (perks.includes(id)) fail('You already own this');
      if (u.flags < item.flags) fail('Not enough flags');
      perks.push(id);
      this.sql.exec('UPDATE users SET flags = flags - ?, perks = ? WHERE id = ?', item.flags, JSON.stringify(perks), u.id);
    } else if (kind === 'color') {
      const c = COLORS[id];
      if (!c) fail('Unknown colour');
      const colors = JSON.parse(u.colors);
      if (colors.includes(id)) fail('You already own this colour');
      if (u.flags < c.flags) fail('Not enough flags');
      colors.push(id);
      this.sql.exec('UPDATE users SET flags = flags - ?, colors = ?, color = ? WHERE id = ?', c.flags, JSON.stringify(colors), id, u.id);
    } else fail('Unknown item');
    this.board = null;
    return this.view(this.row(u.id));
  }

  async setColor({ token, id }) {
    const u = await this.auth(token);
    if (!COLORS[id] || !JSON.parse(u.colors).includes(id)) fail('Unlock this colour first');
    this.sql.exec('UPDATE users SET color = ? WHERE id = ?', id, u.id);
    this.board = null;
    return this.view(this.row(u.id));
  }

  async setImage({ token, image }) {
    const u = await this.auth(token);
    if (!JSON.parse(u.perks).includes('image')) fail('Unlock Custom Image first');
    if (image !== null) {
      if (typeof image !== 'string' || image.length > IMAGE_MAX || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) fail('That image could not be used. Try a smaller PNG or JPEG');
    }
    this.sql.exec('UPDATE users SET image = ? WHERE id = ?', image, u.id);
    return this.view(this.row(u.id));
  }

  async redeem({ token, code }) {
    const u = await this.auth(token);
    const c = String(code || '').trim().toLowerCase();
    const amount = CODES[c];
    if (!amount) fail('That code is not valid');
    const used = JSON.parse(u.codes);
    if (used.includes(c)) fail('You have already used this code');
    used.push(c);
    this.sql.exec('UPDATE users SET flags = flags + ?, codes = ? WHERE id = ?', amount, JSON.stringify(used), u.id);
    this.board = null;
    return { added: amount, ...this.view(this.row(u.id)) };
  }

  // A ticket is issued when a match starts; a win can be claimed once per ticket.
  async startGame({ token }) {
    const u = await this.auth(token);
    const id = randomHex(16), now = Date.now();
    this.sql.exec('INSERT INTO tickets (id, uid, created) VALUES (?, ?, ?)', id, u.id, now);
    this.sql.exec('UPDATE users SET games = games + 1 WHERE id = ?', u.id);
    this.sql.exec('DELETE FROM tickets WHERE created < ?', now - 2 * MAX_GAME_MS);
    return { ticket: id };
  }

  async claimWin({ token, ticket }) {
    const u = await this.auth(token);
    const t = this.sql.exec('SELECT * FROM tickets WHERE id = ?', String(ticket || '')).toArray()[0];
    if (!t || t.uid !== u.id) fail('This game was not started from your account');
    if (t.used) fail('This win was already counted');
    const age = Date.now() - t.created;
    if (age < MIN_WIN_MS) fail('That match was too short to count');
    if (age > MAX_GAME_MS) fail('This win could not be counted');
    this.sql.exec('UPDATE tickets SET used = 1 WHERE id = ?', t.id);
    this.sql.exec('UPDATE users SET flags = flags + ?, wins = wins + 1 WHERE id = ?', WIN_FLAGS, u.id);
    this.board = null;
    return { added: WIN_FLAGS, ...this.view(this.row(u.id)) };
  }

  async leaderboard() {
    if (!this.board || Date.now() - this.board.at > 30000) {
      const rows = this.sql.exec('SELECT name, wins, games, flags, color FROM users WHERE wins > 0 ORDER BY wins DESC, flags DESC, id ASC LIMIT 50').toArray();
      this.board = { at: Date.now(), rows };
    }
    return { players: this.board.rows };
  }

  // what a multiplayer room needs to know about a player
  async profile({ token }) {
    const u = await this.auth(token);
    // the default red is how everyone sees themselves, so it isn't shown to others
    return { name: u.name, perks: JSON.parse(u.perks), color: u.color !== 'red' && COLORS[u.color] ? COLORS[u.color].rgb : null, image: u.image || null };
  }
}
