// WebSocket client for the integration gateway.
//
// The gateway closes connections every ~45 s of wall time and /v1/stream
// resumes "where the night is now", so we reconnect immediately and quietly.
// Messages are de-duplicated on the gateway id in case a reconnect repeats one.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

export class GatewayClient extends EventEmitter {
  /** @param {string} url full ws(s):// URL of the feed */
  constructor(url, { maxRememberedIds = 20000, log = console, staleMs = 30000 } = {}) {
    super();
    this.url = url;
    this.log = log;
    // A connection that stays open but delivers no feed messages is dropped and
    // reopened, so a stalled socket cannot silently end the night. Pings alone
    // do not count: a gateway that keeps pinging but sends no site data is stalled too.
    this.staleMs = staleMs;
    this.lastActivityAt = 0;
    this.seen = new Set();
    this.seenOrder = [];
    this.maxRememberedIds = maxRememberedIds;
    this.backoffMs = 100;
    this.connected = false;
    this.stopped = false;
    this.reconnects = 0;
    this.lastMessageAt = 0;
  }

  start() {
    this.stopped = false;
    this.#connect();
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => this.#checkStale(), Math.min(5000, Math.max(50, this.staleMs / 2)));
    this.watchdog.unref?.();
    return this;
  }

  stop() {
    this.stopped = true;
    clearInterval(this.watchdog);
    this.ws?.terminate();
  }

  #checkStale() {
    if (!this.connected || Date.now() - this.lastActivityAt <= this.staleMs) return;
    this.log.warn?.(`[gateway] nothing received for ${Math.round((Date.now() - this.lastActivityAt) / 1000)}s, reconnecting`);
    this.ws?.terminate(); // emits close (1006), which reconnects
  }

  /** Live stream resumes by itself; a history replay must be asked to resume from where we were. */
  #currentUrl() {
    if (!this.url.includes('/v1/history') || !this.lastGatewayTs) return this.url;
    const u = new URL(this.url);
    u.searchParams.set('from', this.lastGatewayTs);
    return u.toString();
  }

  #connect() {
    const ws = new WebSocket(this.#currentUrl(), { handshakeTimeout: 10000 });
    this.ws = ws;

    ws.on('open', () => {
      this.connected = true;
      this.lastActivityAt = Date.now();
      this.backoffMs = 100;
      this.emit('status', { connected: true, reconnects: this.reconnects });
    });

    ws.on('message', (data) => {
      this.lastActivityAt = Date.now();
      let envelope;
      try {
        envelope = JSON.parse(data.toString('utf8'));
      } catch {
        this.emit('malformed', data.toString('utf8').slice(0, 200));
        return;
      }
      if (envelope?.id) {
        if (this.seen.has(envelope.id)) return;
        this.#remember(envelope.id);
      }
      if (envelope?.gw_ts) this.lastGatewayTs = envelope.gw_ts;
      this.lastMessageAt = Date.now();
      this.emit('message', envelope);
    });

    ws.on('error', (err) => this.log.warn?.(`[gateway] ${err.message}`));

    ws.on('close', (code) => {
      this.connected = false;
      this.emit('status', { connected: false, code, reconnects: this.reconnects });
      if (this.stopped) return;
      // A history replay ends with a normal close; the live stream never should.
      if (code === 1000 && this.url.includes('/v1/history')) {
        this.emit('end');
        return;
      }
      this.reconnects++;
      setTimeout(() => this.#connect(), this.backoffMs);
      this.backoffMs = Math.min(this.backoffMs * 2, 3000);
    });
  }

  #remember(id) {
    this.seen.add(id);
    this.seenOrder.push(id);
    if (this.seenOrder.length > this.maxRememberedIds) this.seen.delete(this.seenOrder.shift());
  }
}
