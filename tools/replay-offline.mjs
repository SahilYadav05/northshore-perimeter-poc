// Runs the engine over recorded nights without cameras or a network, and
// reports what would have reached the operator.
//
//   node tools/replay-offline.mjs [data/history/night-0*.jsonl ...] [--verbose]
//
// Needs data/raw/site.out and data/raw/cameras.out (from GET /v1/site, /v1/cameras).
import fs from 'node:fs';
import { buildSite } from '../src/site.js';
import { normalize } from '../src/feed/normalize.js';
import { Engine } from '../src/engine/engine.js';
import { loadRules } from '../src/config.js';

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
let files = args.filter((a) => !a.startsWith('--'));
if (!files.length) files = fs.readdirSync('data/history').filter((f) => f.endsWith('.jsonl')).sort().map((f) => `data/history/${f}`);

const site = buildSite(JSON.parse(fs.readFileSync('data/raw/site.out', 'utf8')), JSON.parse(fs.readFileSync('data/raw/cameras.out', 'utf8')));
const rules = loadRules();

for (const file of files) {
  const latest = new Map();
  const engine = new Engine({ site, rules, cameras: null, runId: 'offline', onIncident: (inc, detail) => latest.set(inc.incident_id, { ...inc, detail }) });
  const seen = new Set();
  const msgs = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((m) => !seen.has(m.id) && seen.add(m.id));
  for (const m of msgs) engine.handle(normalize(m, site));
  engine.flush();

  const all = [...latest.values()];
  const facing = all.filter((i) => i.classification !== 'nuisance');
  const covered = new Set(all.flatMap((i) => (i.classification === 'sensor_fault' ? [] : i.alarm_ids)));
  const nuisanceAlarms = all.filter((i) => i.classification === 'nuisance').reduce((s, i) => s + i.alarm_ids.length, 0);
  const byCause = {};
  for (const i of all.filter((x) => x.classification === 'nuisance')) byCause[i.cause] = (byCause[i.cause] || 0) + i.alarm_ids.length;

  console.log(`\n=== ${file}: ${engine.counts.alarms} alarms, ${covered.size} covered by incidents, ${nuisanceAlarms} held back ${JSON.stringify(byCause)}`);
  console.log(`    reaching operator: ${facing.length} incidents`);
  for (const i of facing.sort((a, b) => a.opened_at.localeCompare(b.opened_at))) {
    console.log(`    ${i.opened_at.slice(11, 19)} ${i.classification.padEnd(15)} ${i.cause.padEnd(8)} ${i.zones.join(',')} n=${i.alarm_ids.length} | ${i.summary}`);
    if (verbose) console.log(`        why: ${i.detail.reason}`);
  }
}
