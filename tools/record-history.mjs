// Records a window of the gateway's /v1/history replay to a JSON-lines file.
//
//   node --env-file=.env tools/record-history.mjs <from-iso> <to-iso> <outfile> [speed]
//
// The replay socket can drop mid-night, so on close we reconnect from the last
// gateway timestamp we saw. That can repeat a message or two at the seam;
// consumers should de-duplicate on the gateway message id.
import fs from 'node:fs';
import WebSocket from 'ws';

const [from, to, out, speedArg] = process.argv.slice(2);
if (!from || !to || !out) {
  console.error('usage: record-history.mjs <from-iso> <to-iso> <outfile> [speed]');
  process.exit(2);
}
if (!process.env.SANDBOX_URL) {
  console.error('SANDBOX_URL is not set (try: node --env-file=.env ...)');
  process.exit(2);
}

const speed = Number(speedArg || 20);
const wsBase = process.env.SANDBOX_URL.replace(/^http/, 'ws').replace(/\/$/, '');
const toMs = Date.parse(to);
const MAX_RETRIES = 100;

const file = fs.createWriteStream(out, { flags: 'a' });
let count = 0;
let lastTs = from;
let retries = 0;

function connect(start) {
  const qs = new URLSearchParams({ from: start, to, speed: String(speed) });
  const ws = new WebSocket(`${wsBase}/v1/history?${qs}`);
  ws.on('open', () => console.error(`[${out}] connected from ${start}`));
  ws.on('message', (data) => {
    const text = data.toString('utf8').trim();
    file.write(text + '\n');
    count++;
    try {
      const m = JSON.parse(text);
      if (m.gw_ts) lastTs = m.gw_ts;
    } catch { /* keep the raw line; the analyser reports unparsable lines */ }
  });
  ws.on('error', (err) => console.error(`[${out}] error: ${err.message}`));
  ws.on('close', (code) => {
    console.error(`[${out}] closed code=${code} count=${count} last=${lastTs}`);
    const unfinished = Date.parse(lastTs) < toMs - 60_000;
    if (unfinished && retries++ < MAX_RETRIES) {
      setTimeout(() => connect(lastTs), 1000);
    } else {
      file.end(() => console.error(`[${out}] done: ${count} messages${unfinished ? ' (INCOMPLETE)' : ''}`));
    }
  });
}

connect(from);
