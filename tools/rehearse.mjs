// Rehearses the real engine and cameras against a /v1/history replay and
// writes every incident decision to a JSON file (nothing is posted to the sink).
//
//   node --env-file=.env tools/rehearse.mjs <from-iso> <to-iso> <out.json> [speed]
//
// Cameras follow the most recently started replay, so run one rehearsal at a time.
import fs from 'node:fs';
import { loadRules } from '../src/config.js';
import { buildSite } from '../src/site.js';
import { normalize } from '../src/feed/normalize.js';
import { GatewayClient } from '../src/feed/gateway-client.js';
import { Engine } from '../src/engine/engine.js';
import { CameraService } from '../src/cameras/camera-service.js';

const [from, to, out, speed = '20'] = process.argv.slice(2);
const base = process.env.SANDBOX_URL.replace(/\/$/, '');
const quiet = { info() {}, warn() {} };

const [geojson, cams] = await Promise.all([fetch(`${base}/v1/site`).then((r) => r.json()), fetch(`${base}/v1/cameras`).then((r) => r.json())]);
const site = buildSite(geojson, cams);
const rules = loadRules();
const latest = new Map();
const timeline = [];
const engine = new Engine({
  site, rules, runId: 'rehearsal',
  cameras: new CameraService({ baseUrl: base, site, rules, log: quiet }),
  onIncident: (inc, detail) => {
    const prev = latest.get(inc.incident_id);
    if (!prev || prev.classification !== inc.classification) timeline.push({ at: inc.updated_at, id: inc.incident_id, classification: inc.classification, zones: inc.zones });
    latest.set(inc.incident_id, { ...inc, detail });
  },
});

const qs = new URLSearchParams({ from, to, speed });
const gw = new GatewayClient(`${base.replace(/^http/, 'ws')}/v1/history?${qs}`, { log: quiet });
gw.on('message', (m) => { const e = normalize(m, site); if (e.kind !== 'unknown') engine.handle(e); });
gw.on('end', async () => {
  engine.flush();
  await new Promise((r) => setTimeout(r, 3000)); // let in-flight camera checks land
  fs.writeFileSync(out, JSON.stringify({ from, to, counts: engine.counts, timeline, incidents: [...latest.values()] }, null, 2));
  const all = [...latest.values()];
  const facing = all.filter((i) => i.classification !== 'nuisance');
  console.log(`${from} -> ${to}: ${engine.counts.alarms} alarms, ${facing.length} reached the operator`);
  for (const i of facing) console.log(`  ${i.opened_at.slice(11, 19)} ${i.classification} ${i.cause} ${i.zones.join(',')} | ${i.summary}`);
  process.exit(0);
});
gw.start();
