// Entry point: connect to the site gateway, classify alarms, point cameras,
// send incidents and serve the control-room view.
import { loadSettings, loadRules, watchRules, changedSections, defaultRulesFile } from './config.js';
import { buildSite } from './site.js';
import { normalize } from './feed/normalize.js';
import { GatewayClient } from './feed/gateway-client.js';
import { Engine } from './engine/engine.js';
import { CameraService } from './cameras/camera-service.js';
import { IncidentSink } from './sink/incident-sink.js';
import { createWebServer } from './web/server.js';

const log = {
  info: (...a) => console.log(new Date().toISOString(), ...a),
  warn: (...a) => console.warn(new Date().toISOString(), ...a),
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url) {
  // The sandbox may not be reachable the instant the container starts: keep trying.
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok) return await res.json();
      log.warn(`[startup] ${url} -> HTTP ${res.status}`);
    } catch (err) {
      log.warn(`[startup] ${url} -> ${err.message}`);
    }
    await sleep(Math.min(500 * attempt, 5000));
  }
}

async function main() {
  const settings = loadSettings();
  const rulesFile = defaultRulesFile();
  let rules = loadRules(rulesFile);

  const [geojson, cameraList] = await Promise.all([
    fetchJson(`${settings.sandboxUrl}/v1/site`),
    fetchJson(`${settings.sandboxUrl}/v1/cameras`),
  ]);
  const site = buildSite(geojson, cameraList);
  log.info(`[startup] site: ${site.zoneIds.length} zones, ${site.cameras.length} cameras`);

  const sink = new IncidentSink({ url: settings.sinkUrl, log });
  const cameras = new CameraService({ baseUrl: settings.sandboxUrl, site, rules, log });
  let web;

  const engine = new Engine({
    site, rules, cameras,
    onIncident: (incident, detail) => {
      sink.send(incident);
      web?.broadcast('incident', { ...incident, detail });
      if (detail.operatorFacing) log.info(`[incident] ${incident.classification} ${incident.zones.join(',')} ${incident.summary}`);
    },
  });

  const feedUrl = settings.sandboxUrl.replace(/^http/, 'ws') + settings.feedPath;
  const gateway = new GatewayClient(feedUrl, { log });
  let connection = { connected: false, reconnects: 0 };
  let unknown = 0;

  gateway.on('message', (envelope) => {
    const event = normalize(envelope, site);
    if (event.kind === 'unknown') {
      if (unknown++ < 20) log.warn(`[feed] ${event.reason}`);
      return;
    }
    engine.handle(event);
  });
  gateway.on('status', (s) => {
    connection = s;
    if (s.connected && s.reconnects > 0) engine.feedResumed();
  });
  gateway.on('end', () => { log.info('[feed] replay finished'); engine.flush(); });

  const status = () => ({
    now: engine.now,
    connection,
    // Wall-clock age of the last site message: an open socket is not the same as data arriving.
    lastMessageAgeMs: gateway.lastMessageAt ? Date.now() - gateway.lastMessageAt : null,
    weather: engine.state.weatherAt(engine.now),
    zoneHealth: Object.fromEntries(engine.state.zoneHealth),
    guards: recentGuards(engine),
    cameras: cameras.status(),
    counts: engine.counts,
    sink: { ...sink.stats, pending: sink.pending() },
  });

  const publicRules = () => ({ timezoneOffset: rules.timezoneOffset, procedure: rules.procedure || {}, alwaysEscalate: rules.alwaysEscalate?.zones || [] });

  web = createWebServer({
    log,
    getState: () => ({
      site: { geojson: site.geojson, zoneIds: site.zoneIds, cameras: site.cameras },
      rules: publicRules(),
      status: status(),
      incidents: [...engine.incidents.values()].map((x) => ({ ...x.public, detail: x.detail })),
    }),
  });
  await web.listen(settings.port);
  setInterval(() => web.broadcast('status', status()), 1000);

  // If the feed goes quiet (end of the night, outage), send any held-back incident updates.
  setInterval(() => {
    if (Date.now() - gateway.lastMessageAt > 5000) engine.sendPending();
  }, 2000);

  // Site changes (a new always-shown zone, a new guard tag...) apply without a restart.
  watchRules(rulesFile, (next) => {
    const changed = changedSections(rules, next);
    rules = next;
    engine.setRules(next);
    cameras.setRules(next);
    web.broadcast('rules', publicRules());
    log.info(`[rules] site rules reloaded${changed.length ? `: ${changed.join(', ')} changed` : ''}`);
  }, { log });

  gateway.start();
  log.info(`[feed] connecting to ${settings.feedPath}`);

  const shutdown = async () => {
    log.info('[shutdown] flushing incidents');
    gateway.stop();
    engine.flush();
    await sink.idle(5000);
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

/** Where each patrol tag was last heard in the past minute (a tag can reach two readers; latest wins). */
function recentGuards(engine) {
  const since = engine.now - 60000;
  const latest = new Map();
  for (const [zone, reads] of engine.state.tags) {
    for (const r of reads) if (r.t >= since && (!latest.has(r.tag) || latest.get(r.tag).t < r.t)) latest.set(r.tag, { tag: r.tag, zone, t: r.t });
  }
  return [...latest.values()].map(({ tag, zone }) => ({ tag, zone }));
}

main().catch((err) => {
  log.warn(`[fatal] ${err.stack || err.message}`);
  process.exit(1);
});
