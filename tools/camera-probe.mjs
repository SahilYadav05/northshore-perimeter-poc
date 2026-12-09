// Replays a window of history so the cameras follow it, points one camera at a
// zone and polls what it sees.
//
//   node --env-file=.env tools/camera-probe.mjs <from-iso> <to-iso> <camera> <zone> [speed] [lookAfterSec]
//
// Prints the feed time alongside each detection so we can see how quickly the
// camera responds in feed time, not wall time.
import WebSocket from 'ws';

const [from, to, cam, zone, speedArg = '1', lookAfterArg = '5'] = process.argv.slice(2);
const base = process.env.SANDBOX_URL.replace(/\/$/, '');
const wsBase = base.replace(/^http/, 'ws');
const speed = Number(speedArg);
let feedTs = from;
let done = false;

function replay(start) {
  const qs = new URLSearchParams({ from: start, to, speed: String(speed) });
  const ws = new WebSocket(`${wsBase}/v1/history?${qs}`);
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    feedTs = m.gw_ts;
    const x = m.msg;
    if (m.src === 'pids' && (x.type === 'ALARM' || x.event === 'alm')) {
      console.log(`${feedTs.slice(11, 19)}  alarm ${x.zone ?? x.zone_id} level ${x.level ?? x.intensity}`);
    }
  });
  ws.on('close', () => {
    if (Date.parse(feedTs) < Date.parse(to) - 2000) setTimeout(() => replay(feedTs), 200);
    else done = true;
  });
}

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

replay(from);
await new Promise((r) => setTimeout(r, Number(lookAfterArg) * 1000));
const look = await call('POST', `/v1/cameras/${cam}/look`, { zone });
console.log(`${feedTs.slice(11, 19)}  LOOK ${cam}->${zone}: ${look.status} ${JSON.stringify(look.body)}`);
while (!done) {
  const det = await call('GET', `/v1/cameras/${cam}/detection`);
  console.log(`${feedTs.slice(11, 19)}  DET ${det.status} ${JSON.stringify(det.body)}`);
  await new Promise((r) => setTimeout(r, 1500));
}
process.exit(0);
