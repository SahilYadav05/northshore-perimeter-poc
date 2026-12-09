// Exploratory pass over recorded history. Usage: node tools/analyze.mjs data/history
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] || 'data/history';
const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort();

const shapeKey = (m) => Object.keys(m).sort().join(',');
const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

const globalShapes = {};
const samples = {};
for (const f of files) {
  const seen = new Set();
  const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean);
  let dups = 0, bad = 0;
  const msgs = [];
  for (const l of lines) {
    let m; try { m = JSON.parse(l); } catch { bad++; continue; }
    if (seen.has(m.id)) { dups++; continue; }
    seen.add(m.id); msgs.push(m);
  }
  const bySrc = {};
  const offsets = { A: [], B: [] };
  const alarms = {}; // zone -> count
  const states = {};
  const types = {};
  const tags = {}, readers = {};
  const levels = { A: [], B: [] };
  let wind = { maxWind: 0, maxGust: 0, maxRain: 0, dirs: {} };
  let outOfOrder = 0, prevGw = 0;
  for (const m of msgs) {
    const gw = Date.parse(m.gw_ts);
    if (gw < prevGw) outOfOrder++; prevGw = Math.max(prevGw, gw);
    bySrc[m.src] = (bySrc[m.src] || 0) + 1;
    const sk = `${m.src}:${shapeKey(m.msg)}`;
    globalShapes[sk] = (globalShapes[sk] || 0) + 1;
    const x = m.msg;
    if (m.src === 'pids') {
      const isB = 'controller' in x;
      const ctrl = isB ? x.controller : x.ctrl;
      const type = isB ? x.event : x.type;
      types[`${ctrl}:${type}`] = (types[`${ctrl}:${type}`] || 0) + 1;
      const sampleKey = `${ctrl}:${type}`;
      (samples[sampleKey] ||= []).length < 3 && samples[sampleKey].push(m);
      const devTs = isB ? x.time * 1000 : Date.parse(x.ts);
      if (Number.isFinite(devTs)) offsets[ctrl]?.push((gw - devTs) / 1000);
      const st = isB ? x.status : x.zones;
      if (st) for (const [z, s] of Object.entries(st)) if (!/^ok$/i.test(s)) states[`${ctrl}:${z}=${s}`] = (states[`${ctrl}:${z}=${s}`] || 0) + 1;
      if (!/hb|HEARTBEAT/i.test(type)) {
        const z = isB ? (x.zone_id ?? x.zone ?? x.sensor) : x.zone;
        alarms[`${ctrl}:${z}:${type}`] = (alarms[`${ctrl}:${z}:${type}`] || 0) + 1;
        const lv = isB ? (x.level ?? x.intensity ?? x.magnitude) : x.level;
        if (lv != null) levels[ctrl].push(lv);
      }
    } else if (m.src === 'weather') {
      wind.maxWind = Math.max(wind.maxWind, x.wind_kmh); wind.maxGust = Math.max(wind.maxGust, x.gust_kmh);
      wind.maxRain = Math.max(wind.maxRain, x.rain_mm_h);
      const d = Math.round(x.dir_deg / 45) * 45 % 360; wind.dirs[d] = (wind.dirs[d] || 0) + 1;
      (samples['weather'] ||= []).length < 2 && samples['weather'].push(m);
    } else if (m.src === 'ble') {
      tags[x.tag] = (tags[x.tag] || 0) + 1; readers[x.reader] = (readers[x.reader] || 0) + 1;
      (samples['ble'] ||= []).length < 2 && samples['ble'].push(m);
    } else {
      (samples[`other:${m.src}`] ||= []).length < 3 && samples[`other:${m.src}`].push(m);
    }
  }
  const first = msgs[0]?.gw_ts, last = msgs.at(-1)?.gw_ts;
  console.log(`\n===== ${f}: ${msgs.length} msgs (dups ${dups}, bad ${bad}, outOfOrder ${outOfOrder}) ${first} -> ${last}`);
  console.log('by src', bySrc);
  console.log('pids types', types);
  for (const c of ['A', 'B']) console.log(`clock offset ${c} (gw - device, s): p5=${pct(offsets[c], .05)} p50=${pct(offsets[c], .5)} p95=${pct(offsets[c], .95)} min=${pct(offsets[c], 0)} max=${pct(offsets[c], .9999)}`);
  console.log('levels A p50/p95', pct(levels.A, .5), pct(levels.A, .95), ' B', pct(levels.B, .5), pct(levels.B, .95));
  console.log('non-OK zone states', states);
  console.log('weather', JSON.stringify(wind));
  console.log('tags', tags);
  console.log('readers', Object.keys(readers).sort().join(' '));
  const top = Object.entries(alarms).sort((a, b) => b[1] - a[1]);
  console.log('alarm msgs total', top.reduce((s, [, n]) => s + n, 0), 'by zone:', top.map(([k, n]) => `${k}=${n}`).join(' '));
}
console.log('\n===== message shapes across all nights');
for (const [k, n] of Object.entries(globalShapes).sort()) console.log(n, k);
console.log('\n===== samples');
for (const [k, arr] of Object.entries(samples)) { console.log('--', k); for (const s of arr) console.log(JSON.stringify(s)); }
