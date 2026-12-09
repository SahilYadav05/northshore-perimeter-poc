// Prints a normalised, time-ordered timeline for part of a recorded night.
//
//   node tools/timeline.mjs <night.jsonl> [fromHH:MM] [toHH:MM] [--zones=Z12,Z13] [--no-ble] [--no-wx]
//
// Alarms from both controllers are shown with zone names as on the site map and a
// 0-100 level. Times are gateway times (HH:MM:SS), which are trustworthy; the
// controller A clock runs about 190 s behind.
import fs from 'node:fs';

const args = process.argv.slice(2);
const file = args[0];
const flags = Object.fromEntries(args.filter(a => a.startsWith('--')).map(a => {
  const [k, v] = a.slice(2).split('='); return [k, v ?? true];
}));
const [fromHM, toHM] = args.slice(1).filter(a => !a.startsWith('--'));
const zoneFilter = flags.zones ? new Set(String(flags.zones).split(',')) : null;

const site = JSON.parse(fs.readFileSync('data/raw/site.out', 'utf8'));
const bRef = {}; // E-04 -> Z22
for (const f of site.features) {
  if (f.properties.kind === 'fence_zone' && f.properties.controller === 'B') bRef[f.properties.controller_ref] = f.properties.zone;
}
const zA = (n) => `Z${String(n).padStart(2, '0')}`;
const readerZone = (r) => `Z${r.slice(2)}`;

const hm = (iso) => iso.slice(11, 19);
const inWindow = (iso) => {
  const t = iso.slice(11, 16);
  const night = (x) => (x < '12:00' ? '1' : '0') + x; // order 22:00..04:00 correctly
  if (fromHM && night(t) < night(fromHM)) return false;
  if (toHM && night(t) > night(toHM)) return false;
  return true;
};

const seen = new Set();
const msgs = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  .filter(m => !seen.has(m.id) && seen.add(m.id))
  .sort((a, b) => Date.parse(a.gw_ts) - Date.parse(b.gw_ts));

const lastStates = {};
for (const m of msgs) {
  if (!inWindow(m.gw_ts)) continue;
  const x = m.msg;
  let line = null;
  if (m.src === 'pids' && (x.type === 'ALARM' || x.event === 'alm')) {
    const zone = x.ctrl === 'A' ? zA(x.zone) : bRef[x.zone_id] ?? x.zone_id;
    if (zoneFilter && !zoneFilter.has(zone)) continue;
    const level = x.ctrl === 'A' ? x.level : Math.round(x.intensity * 100);
    line = `ALARM ${zone} lvl=${String(level).padStart(3)} ctrl=${x.ctrl ?? x.controller} ${m.id}`;
  } else if (m.src === 'pids') {
    const st = x.zones ?? x.status;
    const bad = Object.entries(st).filter(([, s]) => !/^ok$/i.test(s))
      .map(([z, s]) => `${x.ctrl === 'A' ? zA(z) : bRef[z] ?? z}=${s}`).join(' ');
    const ctrl = x.ctrl ?? x.controller;
    if (bad !== (lastStates[ctrl] ?? '')) line = `STATE ctrl=${ctrl} ${bad || 'all OK again'}`;
    lastStates[ctrl] = bad;
  } else if (m.src === 'weather' && !flags['no-wx']) {
    line = `wx    wind=${x.wind_kmh} gust=${x.gust_kmh} dir=${x.dir_deg} rain=${x.rain_mm_h}`;
  } else if (m.src === 'ble' && !flags['no-ble']) {
    const zone = readerZone(x.reader);
    if (zoneFilter && !zoneFilter.has(zone)) continue;
    line = `tag   ${x.tag} @${zone} rssi=${x.rssi}`;
  }
  if (line) console.log(`${hm(m.gw_ts)}  ${line}`);
}
