// WebSocket client for multiplayer rooms.
export class NetClient {
  constructor(code, name, account, h) {
    this.account = account || '';
    this.code = code;
    this.h = h;
    this.closed = false;
    const key = 'tc_token_' + code;
    this.token = sessionStorage.getItem(key) || Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem(key, this.token);
    this.name = name;
    this.retries = 0;
    this.connect();
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = (this.ws = new WebSocket(`${proto}//${location.host}/api/ws?room=${encodeURIComponent(this.code)}`));
    ws.onopen = () => { this.retries = 0; this.send({ t: 'hello', name: this.name, token: this.token, account: this.account }); };
    clearInterval(this.pinger);
    this.pinger = setInterval(() => this.send({ t: 'ping' }), 5000);
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      const fn = this.h['on' + m.t[0].toUpperCase() + m.t.slice(1)];
      if (fn) fn(m);
    };
    ws.onclose = (e) => {
      if (this.closed) return;
      if (e.code === 1000 || e.code === 4000) { this.h.onClosed?.(e.reason || 'Disconnected'); return; }
      if (this.retries++ < 5) setTimeout(() => !this.closed && this.connect(), 800 * this.retries);
      else this.h.onClosed?.('Connection lost');
    };
  }

  send(m) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  intent(i) { this.send({ t: 'intent', i }); }
  close() { this.closed = true; clearInterval(this.pinger); try { this.ws.close(1000); } catch {} }
  chat(text) { this.send({ t: 'chat', text }); }
}
