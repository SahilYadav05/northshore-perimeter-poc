// Delivers incidents to INCIDENT_SINK_URL. Re-posting the same incident_id
// updates it, so only the newest version of each incident needs to be sent;
// failed posts are retried with backoff without blocking the others.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class IncidentSink {
  constructor({ url, log = console, fetchImpl = fetch, concurrency = 4, maxAttempts = 6 }) {
    this.url = url;
    this.log = log;
    this.fetch = fetchImpl;
    this.concurrency = concurrency;
    this.maxAttempts = maxAttempts;
    this.latest = new Map();   // incident_id -> newest payload not yet delivered
    this.queue = [];           // incident ids waiting to send
    this.active = 0;
    this.stats = { posted: 0, failed: 0, retries: 0, lastError: null };
  }

  send(incident) {
    const id = incident.incident_id;
    const queued = this.latest.has(id);
    this.latest.set(id, structuredClone(incident));
    if (!queued) this.queue.push(id);
    this.#drain();
  }

  pending() { return this.latest.size; }

  /** Resolves when everything queued has been delivered or given up on (or the timeout passes). */
  async idle(timeoutMs = 10000) {
    const end = Date.now() + timeoutMs;
    while ((this.latest.size || this.active) && Date.now() < end) await sleep(50);
  }

  #drain() {
    while (this.active < this.concurrency && this.queue.length) {
      const id = this.queue.shift();
      this.active++;
      this.#deliver(id).finally(() => { this.active--; this.#drain(); });
    }
  }

  async #deliver(id) {
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const payload = this.latest.get(id);
      if (!payload) return;
      try {
        const res = await this.fetch(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          this.stats.posted++;
          // A newer version may have arrived while this one was in flight.
          if (this.latest.get(id) === payload) this.latest.delete(id);
          else attempt = 0;
          continue;
        }
        const text = await res.text().catch(() => '');
        this.stats.lastError = `HTTP ${res.status} ${text.slice(0, 200)}`;
        // Other 4xx means the payload itself is wrong and retrying won't help;
        // 408 and 429 mean "busy, try again later".
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) break;
      } catch (err) {
        this.stats.lastError = err.message;
      }
      this.stats.retries++;
      await sleep(Math.min(250 * 2 ** attempt, 4000));
    }
    if (this.latest.has(id)) {
      this.stats.failed++;
      this.log.warn?.(`[sink] gave up on ${id}: ${this.stats.lastError}`);
      this.latest.delete(id);
    }
  }
}
