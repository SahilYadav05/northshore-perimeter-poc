// Points PTZ cameras at zones and reports what their vision system sees.
//
// Each camera works one job at a time from a priority queue. A job points the
// camera, waits out BUSY, then takes several readings and reports the majority
// label: single readings are noisy (tree-line monkeys sometimes read as
// "person" at ~0.5). Readings for a different zone than requested are ignored
// and the camera is re-pointed, because a feed reconnect can reset positions.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LABELS = ['person', 'animal', 'vehicle'];

export class CameraService {
  constructor({ baseUrl, site, rules, log = console, fetchImpl = fetch }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.site = site;
    this.rules = rules.camera;
    this.log = log;
    this.fetch = fetchImpl;
    this.cameras = new Map(site.cameras.map((c) => [c.id, { id: c.id, queue: [], running: null, zone: null, lastReading: null }]));
  }

  setRules(rules) { this.rules = rules.camera; }

  /** @returns {Promise<object|null>} majority reading, or null when no camera covers the zone */
  /**
   * @param {object} [o]
   * @param {number} [o.notBefore] feed-time ms: readings timestamped earlier are old footage and are skipped
   */
  request(zone, { priority = 1, notBefore = -Infinity } = {}) {
    const candidates = (this.site.camerasByZone.get(zone) || []).map((id) => this.cameras.get(id)).filter(Boolean);
    if (!candidates.length) return Promise.resolve(null);
    const cam = candidates.find((c) => !c.running) || candidates[0];

    const shared = (cam.running?.zone === zone && cam.running) || cam.queue.find((j) => j.zone === zone);
    if (shared) {
      shared.priority = Math.max(shared.priority, priority);
      return shared.promise;
    }

    let resolve;
    const job = { zone, priority, notBefore, promise: new Promise((r) => { resolve = r; }), resolve };
    cam.queue.push(job);
    cam.queue.sort((a, b) => b.priority - a.priority);
    this.#pump(cam);
    return job.promise;
  }

  status() {
    return [...this.cameras.values()].map((c) => ({
      id: c.id, zone: c.zone, busy: !!c.running, queued: c.queue.length, lastReading: c.lastReading,
    }));
  }

  async #pump(cam) {
    if (cam.running || !cam.queue.length) return;
    const job = cam.queue.shift();
    cam.running = job;
    let result;
    try {
      result = await this.#look(cam, job.zone, job.notBefore);
    } catch (err) {
      this.log.warn?.(`[camera ${cam.id}] ${err.message}`);
      result = { status: 'error', camera: cam.id, zone: job.zone };
    }
    cam.running = null;
    job.resolve(result);
    this.#pump(cam);
  }

  async #look(cam, zone, notBefore = -Infinity) {
    const deadline = Date.now() + this.rules.timeoutMs;
    const pointed = await this.#point(cam, zone, deadline);
    if (pointed !== 'ok') return { status: pointed, camera: cam.id, zone };

    const readings = [];
    const seenTs = new Set();
    let repoints = 0;
    while (readings.length < this.rules.readings && Date.now() < deadline) {
      await sleep(this.rules.pollIntervalMs);
      const res = await this.#call('GET', `/v1/cameras/${cam.id}/detection`);
      if (res.status === 409) continue;
      if (res.status !== 200 || !res.body) continue;
      const d = res.body;
      if (d.zone !== zone) {
        if (repoints++ < 2) await this.#point(cam, zone, deadline);
        continue;
      }
      if (seenTs.has(d.ts)) continue;
      seenTs.add(d.ts);
      if (Date.parse(d.ts) < notBefore) continue; // footage from before the alarm says nothing about it
      readings.push(d);
      cam.lastReading = { zone: d.zone, label: d.label, confidence: d.confidence, ts: d.ts };
    }
    if (!readings.length) return { status: 'timeout', camera: cam.id, zone };
    return { status: 'ok', camera: cam.id, zone, ...majority(readings, this.rules.shareForLabel) };
  }

  async #point(cam, zone, deadline) {
    while (Date.now() < deadline) {
      const res = await this.#call('POST', `/v1/cameras/${cam.id}/look`, { zone });
      if (res.status === 202) { cam.zone = zone; return 'ok'; }
      if (res.status === 422) return 'not_covered';
      if (res.status === 409) { await sleep(this.rules.pollIntervalMs); continue; }
      await sleep(500);
    }
    return 'timeout';
  }

  async #call(method, path, body) {
    try {
      const res = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(5000),
      });
      let parsed = null;
      try { parsed = await res.json(); } catch { /* empty body */ }
      return { status: res.status, body: parsed };
    } catch (err) {
      return { status: 0, error: err.message };
    }
  }
}

/**
 * Turns several readings into one verdict.
 * - A label seen in at least `share` of readings wins, with its mean confidence.
 * - If the camera saw both a person and an animal, one must outnumber the other
 *   at least two to one to win; otherwise the verdict is 'uncertain'. Tree-line
 *   monkeys read as a person about one time in seven (at ~0.5), so a split vote
 *   must not become an intrusion on its own.
 * - Otherwise 'none'.
 */
export function majority(readings, share = 0.5) {
  const counts = {};
  for (const r of readings) (counts[r.label] ||= []).push(r.confidence);
  const n = readings.length;
  const person = counts.person?.length || 0;
  const animal = counts.animal?.length || 0;
  const result = (label, confs) => ({ label, confidence: confs.length ? mean(confs) : 0, readings: n, counts: tally(counts) });

  if (person && animal) {
    if (animal >= 2 * person) return result('animal', counts.animal);
    if (person >= 2 * animal && person / n >= share) return result('person', counts.person);
    return result('uncertain', [...counts.person, ...counts.animal]);
  }

  const best = LABELS
    .map((label) => ({ label, confs: counts[label] || [] }))
    .sort((a, b) => b.confs.length - a.confs.length)[0];
  if (best && best.confs.length / n >= share) return result(best.label, best.confs);
  return result('none', counts.none || []);
}

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const tally = (counts) => Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v.length]));
