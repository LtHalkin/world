// Accounts on the client: log in / sign up, the flag shop and the global leaderboard.
import { PERKS, COLORS, WIN_FLAGS, IMAGE_MAX } from './shop.js';
import { isProfane } from './profanity.js';
import { iconDataURL } from './icons.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
export const fmtFlags = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(n % 1e6 ? 2 : 0) + 'M' : n >= 1e3 ? +(n / 1e3).toFixed(n % 1e3 ? 1 : 0) + 'K' : String(n));
const FLAG = '<svg class="flag-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4m0 0h11l-2 4 2 4H5"/></svg>';

export const acct = {
  token: localStorage.getItem('tw_token') || '',
  account: null,
  onChange: () => {},
};

async function api(method, body = {}) {
  const r = await fetch('/api/account/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(acct.token ? { authorization: 'Bearer ' + acct.token } : {}) },
    body: JSON.stringify(body),
  });
  let d;
  try { d = await r.json(); } catch { d = { error: 'The server could not be reached' }; }
  if (d.account) { acct.account = d.account; acct.onChange(); }
  if (d.error === 'Please log in again') setToken('');
  return d;
}
function setToken(t) {
  acct.token = t;
  if (t) localStorage.setItem('tw_token', t); else { localStorage.removeItem('tw_token'); acct.account = null; acct.onChange(); }
}

export async function loadAccount() {
  if (!acct.token) return;
  try { await api('me'); } catch {}
}

// what goes into a singleplayer match config for this player
export function playerProfile(fallbackName) {
  const a = acct.account;
  if (!a) return { name: fallbackName, perks: [] };
  return { name: a.name, perks: a.perks, color: a.color !== 'red' && COLORS[a.color] ? COLORS[a.color].rgb : null, image: a.image };
}

// ----- match tickets: a win is only counted for a match started while logged in
export async function startTicket() {
  if (!acct.account) return null;
  try { const d = await api('startGame'); return d.ticket || null; } catch { return null; }
}
export async function claimWin(ticket) {
  if (!ticket || !acct.account) return null;
  try { return await api('claimWin', { ticket }); } catch { return { error: 'The server could not be reached' }; }
}

// ------------------------------------------------------------------ homepage bar
export function renderBar() {
  const bar = $('acctBar'), a = acct.account;
  if (!a) {
    bar.innerHTML = `<span class="acct-guest">Playing as a guest · win to earn ${FLAG}</span>
      <span class="acct-btns"><button class="chip-btn" data-acct="login">Log in</button><button class="chip-btn primary" data-acct="signup">Sign up</button><button class="chip-btn" data-acct="board">Leaderboard</button></span>`;
  } else {
    const col = COLORS[a.color] ? rgb(COLORS[a.color].rgb) : '#e83a30';
    const av = a.image ? `<img class="acct-av" src="${a.image}" alt="">` : `<span class="acct-av" style="background:${col}">${esc(a.name[0].toUpperCase())}</span>`;
    bar.innerHTML = `<span class="acct-me">${av}<span><b>${esc(a.name)}</b><small>${a.wins} win${a.wins === 1 ? '' : 's'}</small></span><span class="acct-flags" title="Flags">${FLAG}${fmtFlags(a.flags)}</span></span>
      <span class="acct-btns"><button class="chip-btn primary" data-acct="shop">Shop</button><button class="chip-btn" data-acct="board">Leaderboard</button><button class="chip-btn" data-acct="logout">Log out</button></span>`;
  }
  $('nameField').classList.toggle('hidden', !!a);
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-acct]');
  if (!b) return;
  const v = b.dataset.acct;
  if (v === 'logout') { api('logout'); setToken(''); return; }
  if (v === 'close') return closeAcct();
  openAcct(v);
});

// ------------------------------------------------------------------ overlay
let view = null;
export function openAcct(v) {
  view = v;
  $('acct').classList.remove('hidden');
  render();
}
function closeAcct() { $('acct').classList.add('hidden'); view = null; }
$('acct').addEventListener('click', (e) => { if (e.target.id === 'acct') closeAcct(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && view) closeAcct(); });

function render() {
  const card = $('acctCard');
  if (view === 'login' || view === 'signup') return renderAuth(card);
  if (view === 'shop') return renderShop(card);
  if (view === 'board') return renderBoard(card);
}

function renderAuth(card) {
  const signup = view === 'signup';
  card.innerHTML = `<button class="acct-x" data-acct="close" aria-label="Close">✕</button>
    <h2>${signup ? 'Create account' : 'Log in'}</h2>
    <p class="acct-sub">${signup ? `Win matches to earn <b>${fmtFlags(WIN_FLAGS)} flags</b> each, then spend them on weapons, colours and more.` : 'Welcome back, Commander.'}</p>
    <form id="authForm" class="acct-form" autocomplete="on">
      <label><span class="home-label">Username</span><input id="authName" maxlength="16" autocomplete="username" autocapitalize="off" spellcheck="false" required></label>
      <label><span class="home-label">Password</span><input id="authPass" type="password" maxlength="72" autocomplete="${signup ? 'new-password' : 'current-password'}" required></label>
      ${signup ? '<p class="acct-hint">3–16 letters, numbers or _. Passwords need at least 6 characters.</p>' : ''}
      <p class="home-error" id="authErr" role="alert"></p>
      <button class="big-btn" type="submit">${signup ? 'Create account' : 'Log in'}</button>
    </form>
    <p class="acct-switch">${signup ? 'Already have an account? <button class="link-btn" data-acct="login">Log in</button>' : 'New here? <button class="link-btn" data-acct="signup">Create an account</button>'}</p>`;
  $('authName').focus();
  $('authForm').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('authName').value.trim(), password = $('authPass').value;
    const err = $('authErr');
    if (signup && !/^[A-Za-z0-9_]{3,16}$/.test(name)) { err.textContent = 'Usernames are 3–16 letters, numbers or _'; return; }
    if (signup && isProfane(name)) { err.textContent = 'That username is not allowed'; return; }
    if (signup && password.length < 6) { err.textContent = 'Passwords need at least 6 characters'; return; }
    err.textContent = '';
    const btn = card.querySelector('button[type=submit]');
    btn.disabled = true;
    const d = await api(signup ? 'signup' : 'login', { name, password }).catch(() => ({ error: 'The server could not be reached' }));
    btn.disabled = false;
    if (d.error) { err.textContent = d.error; return; }
    setToken(d.token);
    acct.onChange();
    closeAcct();
  };
}

function renderShop(card) {
  const a = acct.account;
  if (!a) return openAcct('login');
  const perk = (id) => {
    const p = PERKS[id], owned = a.perks.includes(id);
    return `<div class="shop-item ${owned ? 'owned' : ''}">
      <img src="${iconDataURL(id, 64)}" alt="">
      <div class="si-body"><b>${p.name}</b><span>${esc(p.desc)}</span></div>
      ${owned ? '<span class="si-owned">Owned</span>' : `<button class="mid-btn buy" data-buy="perk:${id}" ${a.flags < p.flags ? 'disabled' : ''}>${FLAG}${fmtFlags(p.flags)}</button>`}
    </div>`;
  };
  const colors = Object.entries(COLORS).map(([id, c]) => {
    const owned = a.colors.includes(id), on = a.color === id;
    return `<button class="swatch-btn ${on ? 'on' : ''} ${owned ? 'owned' : ''}" data-color="${id}" title="${c.name}${owned ? '' : ' · ' + fmtFlags(c.flags) + ' flags'}">
      <span style="background:${rgb(c.rgb)}"></span><small>${on ? 'Using' : owned ? c.name : FLAG + fmtFlags(c.flags)}</small></button>`;
  }).join('');
  const hasImage = a.perks.includes('image');
  card.innerHTML = `<button class="acct-x" data-acct="close" aria-label="Close">✕</button>
    <h2>Shop</h2>
    <p class="acct-sub">You have <b class="acct-flags">${FLAG}${fmtFlags(a.flags)}</b> flags. Every win earns ${fmtFlags(WIN_FLAGS)}. Unlocks are yours for good.</p>
    <p class="home-error" id="shopErr" role="alert"></p>
    <h3 class="shop-h">Weapons &amp; support</h3>
    ${perk('reinforce')}${perk('scatter')}${perk('antimatter')}
    <h3 class="shop-h">Nation colour</h3>
    <div class="swatches">${colors}</div>
    <h3 class="shop-h">Custom image</h3>
    ${hasImage ? `<div class="shop-item owned img-row">
        ${a.image ? `<img src="${a.image}" alt="Your image" class="img-prev">` : '<span class="img-prev empty">?</span>'}
        <div class="si-body"><b>Your image</b><span>Shown above your nation's name on the map. Square pictures work best.</span></div>
        <span class="img-btns"><label class="mid-btn">Upload<input type="file" id="imgFile" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label>${a.image ? '<button class="link-btn" id="imgRemove">Remove</button>' : ''}</span>
      </div>` : perk('image')}
    <h3 class="shop-h">Have a code?</h3>
    <form class="join-row" id="codeForm"><input id="promoInput" maxlength="24" placeholder="Enter code" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="mid-btn" type="submit">Redeem</button></form>`;
  const err = $('shopErr');
  const run = async (fn) => { err.textContent = ''; const d = await fn().catch(() => ({ error: 'The server could not be reached' })); if (d.error) err.textContent = d.error; else render(); return d; };
  card.querySelectorAll('[data-buy]').forEach((b) => (b.onclick = () => {
    const [kind, id] = b.dataset.buy.split(':');
    const item = kind === 'perk' ? PERKS[id] : COLORS[id];
    if (confirm(`Unlock ${item.name} for ${fmtFlags(item.flags)} flags?`)) run(() => api('unlock', { kind, id }));
  }));
  card.querySelectorAll('[data-color]').forEach((b) => (b.onclick = () => {
    const id = b.dataset.color, c = COLORS[id];
    if (a.colors.includes(id)) run(() => api('setColor', { id }));
    else if (a.flags < c.flags) err.textContent = `You need ${fmtFlags(c.flags)} flags for ${c.name}`;
    else if (confirm(`Unlock ${c.name} for ${fmtFlags(c.flags)} flags?`)) run(() => api('unlock', { kind: 'color', id }));
  }));
  $('codeForm').onsubmit = async (e) => {
    e.preventDefault();
    const code = $('promoInput').value.trim();
    if (!code) return;
    const d = await run(() => api('redeem', { code }));
    if (d && d.added) setTimeout(() => { const e2 = $('shopErr'); if (e2) { e2.textContent = `+${fmtFlags(d.added)} flags added!`; e2.classList.add('good'); } }, 0);
  };
  const file = $('imgFile');
  if (file) file.onchange = async () => {
    const f = file.files[0];
    if (!f) return;
    try {
      const url = await squareImage(f, 64);
      run(() => api('setImage', { image: url }));
    } catch { err.textContent = 'That picture could not be read'; }
  };
  const rm = $('imgRemove');
  if (rm) rm.onclick = () => run(() => api('setImage', { image: null }));
}

// crop to a square in the middle and shrink, so the upload is a few KB
function squareImage(file, px) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = px;
      const s = Math.min(im.naturalWidth, im.naturalHeight);
      c.getContext('2d').drawImage(im, (im.naturalWidth - s) / 2, (im.naturalHeight - s) / 2, s, s, 0, 0, px, px);
      URL.revokeObjectURL(im.src);
      let url = c.toDataURL('image/png');
      if (url.length > IMAGE_MAX) url = c.toDataURL('image/jpeg', 0.85);
      if (url.length > IMAGE_MAX) url = c.toDataURL('image/jpeg', 0.6);
      resolve(url);
    };
    im.onerror = reject;
    im.src = URL.createObjectURL(file);
  });
}

async function renderBoard(card) {
  // skeleton rows while the board loads, then the real rows fade in one after another
  const skel = Array.from({ length: 8 }, (_, i) => `<tr class="skel"><td><i style="width:14px"></i></td><td><i style="width:${50 + ((i * 37) % 45)}%"></i></td><td><i style="width:22px"></i></td><td><i style="width:22px"></i></td><td><i style="width:40px"></i></td></tr>`).join('');
  card.innerHTML = `<button class="acct-x" data-acct="close" aria-label="Close">✕</button><h2>Leaderboard</h2><p class="acct-sub">Loading the top commanders…</p>
    <div class="board-wrap"><table class="board"><thead><tr><th>#</th><th>Commander</th><th>Wins</th><th>Games</th><th>Flags</th></tr></thead><tbody>${skel}</tbody></table></div>`;
  let d;
  try { d = await fetch('/api/leaderboard').then((r) => r.json()); } catch { d = { error: 'The server could not be reached' }; }
  if (view !== 'board') return;
  if (d.error) { card.querySelector('.acct-sub').textContent = d.error; return; }
  const me = acct.account?.name;
  const rows = d.players.map((p, i) => `<tr class="reveal ${p.name === me ? 'me' : ''}" style="animation-delay:${Math.min(i, 20) * 35}ms"><td>${i + 1}</td><td><span class="swatch" style="background:${rgb((COLORS[p.color] || COLORS.red).rgb)}"></span>${esc(p.name)}</td><td>${p.wins}</td><td>${p.games}</td><td>${fmtFlags(p.flags)}</td></tr>`).join('');
  card.innerHTML = `<button class="acct-x" data-acct="close" aria-label="Close">✕</button>
    <h2>Leaderboard</h2>
    <p class="acct-sub">The top commanders by wins. ${acct.account ? '' : '<button class="link-btn" data-acct="signup">Create an account</button> to get on it.'}</p>
    ${d.players.length ? `<div class="board-wrap"><table class="board"><thead><tr><th>#</th><th>Commander</th><th>Wins</th><th>Games</th><th>Flags</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="acct-sub">No wins yet. Be the first!</p>'}`;
}
