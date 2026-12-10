// Control-room view: fence map plus the incidents that need the operator.
// Live updates arrive over Server-Sent Events from /api/events.

const SVG = 'http://www.w3.org/2000/svg';
const RANK = { intrusion: 3, sensor_fault: 2, operator_review: 1, nuisance: 0 };
const STALE_FEED_MS = 20000; // controllers send heartbeats every 10 s, so 20 s of nothing means the feed has stalled
const LABEL = { intrusion: 'Intrusion', operator_review: 'Check', sensor_fault: 'Sensor fault' };
const CAUSE = { weather: 'Weather', patrol: 'Patrol', animal: 'Animals', unknown: 'Unexplained weak hits', person: 'Person', tamper: 'Tamper' };

const state = {
  site: null,
  status: null,
  incidents: new Map(),
  offset: '+05:30',
  acks: loadAcks(),        // incident_id -> { classification, alarms } at the moment it was acknowledged
  alwaysShown: [],         // zones where every alarm must be seen (insurer rule)
  focus: null,
  seen: new Set(),
  sound: false,
};

const $ = (id) => document.getElementById(id);
let projection;
const zoneEls = new Map();

// ------------------------------------------------------------------ startup

const initial = await fetch('/api/state').then((r) => r.json());
state.site = initial.site;
state.offset = initial.rules?.timezoneOffset || state.offset;
state.procedure = initial.rules?.procedure || {};
state.alwaysShown = initial.rules?.alwaysEscalate || [];
state.status = initial.status;
for (const inc of initial.incidents) { state.incidents.set(inc.incident_id, inc); state.seen.add(inc.incident_id); reopenIfChanged(inc); }
drawMap();
render();

const events = new EventSource('/api/events');
events.addEventListener('incident', (e) => {
  const inc = JSON.parse(e.data);
  const prev = state.incidents.get(inc.incident_id);
  state.incidents.set(inc.incident_id, inc);
  reopenIfChanged(inc);
  if (inc.classification === 'intrusion' && (!prev || prev.classification !== 'intrusion')) alertSound();
  scheduleRender();
});
events.addEventListener('status', (e) => { state.status = JSON.parse(e.data); scheduleRender(); });
events.addEventListener('rules', (e) => {
  const rules = JSON.parse(e.data);
  state.offset = rules.timezoneOffset || state.offset;
  state.procedure = rules.procedure || {};
  state.alwaysShown = rules.alwaysEscalate || [];
  scheduleRender();
});
events.onerror = () => setFeed(false, 'View reconnecting');

// Events sent while the page was not connected are not replayed: neither those
// between the first /api/state load and the stream opening, nor those during a
// reconnect. So every time the stream opens, load the current incidents and
// merge in whatever was missed.
events.onopen = () => resync();

async function resync() {
  let latest;
  try { latest = await fetch('/api/state').then((r) => r.json()); } catch { return; }
  state.status = latest.status;
  state.offset = latest.rules?.timezoneOffset || state.offset;
  state.procedure = latest.rules?.procedure || {};
  state.alwaysShown = latest.rules?.alwaysEscalate || [];
  // Take every incident as the server has it now. A class can change without the
  // time or alarm count changing (a camera answer in the same feed second), so
  // nothing is skipped as "unchanged". Only a version the page already has that
  // is newer (a live update that overtook this request) is kept.
  for (const inc of latest.incidents) {
    const prev = state.incidents.get(inc.incident_id);
    const prevIsNewer = prev && (prev.updated_at > inc.updated_at
      || (prev.updated_at === inc.updated_at && RANK[prev.classification] > RANK[inc.classification]));
    if (prevIsNewer) continue;
    state.incidents.set(inc.incident_id, inc);
    reopenIfChanged(inc);
    if (inc.classification === 'intrusion' && (!prev || prev.classification !== 'intrusion')) alertSound();
  }
  scheduleRender();
}

$('sound').addEventListener('click', () => {
  state.sound = !state.sound;
  $('sound').setAttribute('aria-pressed', String(state.sound));
  $('sound').textContent = state.sound ? 'Sound on' : 'Sound off';
  if (state.sound) alertSound(true);
});
$('held-toggle').addEventListener('click', () => {
  const list = $('held-list');
  list.hidden = !list.hidden;
  $('held-toggle').textContent = list.hidden ? 'Show' : 'Hide';
  $('held-toggle').setAttribute('aria-expanded', String(!list.hidden));
});

// ------------------------------------------------------------------ rendering

let pending = false;
function scheduleRender() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; render(); });
}

function render() {
  renderBar();
  renderAttention();
  renderHeld();
  renderMapState();
}

function renderBar() {
  const s = state.status;
  if (!s?.now) return;
  const iso = siteIso(s.now);
  $('clock').textContent = iso.slice(11, 19);
  $('date').textContent = `${iso.slice(0, 10)} · site time`;
  const w = s.weather;
  $('weather').textContent = w
    ? `Wind ${w.windKmh} km/h, gusts ${w.gustKmh} from ${compass(w.dirDeg)}${w.rainMmH ? ` · rain ${w.rainMmH} mm/h` : ''}`
    : 'No weather yet';
  const age = s.lastMessageAgeMs;
  if (!s.connection?.connected) setFeed(false, 'Reconnecting');
  else if (age == null || age > STALE_FEED_MS) setFeed(false, age == null ? 'No data yet' : `No data for ${Math.round(age / 1000)}s`);
  else setFeed(true, 'Live');
}

function setFeed(ok, text) {
  const el = $('feed');
  el.classList.toggle('live', !!ok);
  el.classList.toggle('down', !ok);
  el.querySelector('span').textContent = text;
}

function operatorIncidents() {
  return [...state.incidents.values()].filter((i) => i.classification !== 'nuisance');
}

function renderAttention() {
  const open = [];
  const handled = [];
  for (const inc of operatorIncidents()) (state.acks[inc.incident_id] ? handled : open).push(inc);
  const order = (a, b) => (RANK[b.classification] - RANK[a.classification]) || b.updated_at.localeCompare(a.updated_at);
  open.sort(order);
  handled.sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  $('attention').replaceChildren(...open.map((i) => card(i, false)));
  $('handled').replaceChildren(...handled.slice(0, 50).map((i) => card(i, true)));
  $('attention-count').textContent = open.length;
  $('attention-count').classList.toggle('hot', open.some((i) => i.classification === 'intrusion'));
  $('handled-count').textContent = handled.length;
  $('all-clear').hidden = open.length > 0;
}

function card(inc, compact) {
  const li = document.createElement('li');
  li.className = `card ${inc.classification}`;
  if (!compact && inc.classification === 'intrusion' && !state.seen.has(inc.incident_id)) li.classList.add('new');

  const top = el('div', 'card-top');
  const left = el('div');
  left.append(el('div', 'badge', LABEL[inc.classification] || inc.classification), el('div', 'card-zone', zonesText(inc.zones)));
  const n = inc.detail?.alarmCount ?? inc.alarm_ids.length;
  top.append(left, el('div', 'card-time', `${inc.opened_at.slice(11, 19)} · ${n} ${inc.classification === 'sensor_fault' ? 'msgs' : n === 1 ? 'alarm' : 'alarms'}`));

  li.append(top, el('p', 'card-summary', inc.summary));
  if (!compact) {
    li.append(guardLine(inc.detail?.nearestGuard, nearestGate(inc.zones[0])));
    const steps = inc.classification === 'intrusion'
      ? [state.procedure.check, state.procedure.serious]
      : [state.procedure.check];
    for (const step of steps.filter(Boolean)) li.append(el('p', `card-step${inc.classification === 'intrusion' ? ' serious' : ''}`, step));
  }
  if (inc.detail?.reason && !inc.summary.includes(inc.detail.reason)) li.append(el('p', 'card-why', `Why: ${inc.detail.reason}`));

  const actions = el('div', 'card-actions');
  const show = el('button', '', 'Show on map');
  show.addEventListener('click', () => { state.focus = inc.zones; state.seen.add(inc.incident_id); scheduleRender(); });
  actions.append(show);
  if (!compact) {
    const ack = el('button', 'primary', 'Acknowledge');
    ack.addEventListener('click', () => {
      state.acks[inc.incident_id] = { classification: inc.classification, alarms: inc.alarm_ids.length };
      state.seen.add(inc.incident_id);
      saveAcks();
      scheduleRender();
    });
    actions.append(ack);
  }
  li.append(actions);
  li.addEventListener('mouseenter', () => { state.focus = inc.zones; renderMapState(); });
  return li;
}

function guardLine(g, gate) {
  const gateText = gate ? ` Nearest gate: ${gate}.` : '';
  if (!g) return el('p', 'card-guard none', `No patrol guard heard on the fence in the last 3 minutes.${gateText}`);
  const where = g.zonesAway === 0 ? `at ${g.zone}` : `at ${g.zone}, ${g.zonesAway} zone${g.zonesAway === 1 ? '' : 's'} away`;
  return el('p', 'card-guard', `Nearest guard: ${g.tag} ${where} (heard ${g.heardAt}).${gateText}`);
}

/** Name of the gate closest to the middle of a zone, measured on the map. */
function nearestGate(zone) {
  const z = zoneEls.get(zone);
  if (!z || !state.gates?.length) return null;
  let best = null;
  for (const g of state.gates) {
    const d = Math.hypot(g.x - z.mid[0], g.y - z.mid[1]);
    if (!best || d < best.d) best = { name: g.name, d };
  }
  return best?.name ?? null;
}

function renderHeld() {
  const held = [...state.incidents.values()].filter((i) => i.classification === 'nuisance');
  const byCause = {};
  let total = 0;
  for (const i of held) {
    const n = i.alarm_ids.length;
    byCause[i.cause] = (byCause[i.cause] || 0) + n;
    total += n;
  }
  const all = state.status?.counts?.alarms ?? 0;
  $('held-total').textContent = all ? `${total} of ${all} alarms never reached the operator` : '';
  $('held-chips').replaceChildren(...Object.entries(byCause).sort((a, b) => b[1] - a[1])
    .map(([cause, n]) => el('span', 'chip', `${CAUSE[cause] || cause}: ${n}`)));
  if (!$('held-list').hidden) {
    held.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    $('held-list').replaceChildren(...held.slice(0, 100).map((i) => el('li', '', `${i.opened_at.slice(11, 19)}  ${i.summary}`)));
  }
}

// ------------------------------------------------------------------ map

function drawMap() {
  const svg = $('map');
  const gj = state.site.geojson;
  const pts = [];
  for (const f of gj.features) collect(f.geometry.coordinates, pts);
  const lat0 = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const k = Math.cos((lat0 * Math.PI) / 180);
  const xs = pts.map((p) => p[0] * k);
  const ys = pts.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const W = 1000;
  const pad = 70;
  const scale = (W - 2 * pad) / (maxX - minX);
  const H = (maxY - minY) * scale + 2 * pad;
  projection = ([lon, lat]) => [pad + (lon * k - minX) * scale, pad + (maxY - lat) * scale];
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.replaceChildren();

  const layer = (name) => { const g = node('g', { class: name }); svg.append(g); return g; };
  const base = layer('base');
  const fence = layer('fence');
  const overlay = layer('overlay');

  const centroid = fenceCentroid(gj);

  for (const f of gj.features) {
    const p = f.properties;
    if (p.kind === 'coastline') {
      const line = f.geometry.coordinates.map(projection);
      const sea = [...line, [line.at(-1)[0], 0], [line[0][0], 0]];
      base.append(node('polygon', { class: 'sea', points: sea.map((q) => q.join(',')).join(' ') }));
      base.append(node('polyline', { class: 'coast', points: line.map((q) => q.join(',')).join(' ') }));
      const mid = line[Math.floor(line.length / 2)];
      base.append(text('sea-label', mid[0], Math.max(14, mid[1] - 14), 'SEA', 'middle'));
    }
    if (p.kind === 'building' || p.kind === 'tree_line') {
      const ring = f.geometry.coordinates[0].map(projection);
      base.append(node('polygon', { class: p.kind === 'building' ? 'building' : 'tree', points: ring.map((q) => q.join(',')).join(' ') }));
      if (p.name) {
        const c = ring.slice(0, -1).reduce((s, q) => [s[0] + q[0] / (ring.length - 1), s[1] + q[1] / (ring.length - 1)], [0, 0]);
        base.append(text('building-label', c[0], c[1], p.name, 'middle'));
      }
    }
  }

  for (const f of gj.features.filter((x) => x.properties.kind === 'fence_zone')) {
    const z = f.properties.zone;
    const line = f.geometry.coordinates.map(projection);
    const path = node('polyline', { class: 'zone', points: line.map((q) => q.join(',')).join(' ') });
    path.append(node('title', {}, `${z} · ${f.properties.side} · controller ${f.properties.controller}${f.properties.camera ? ` · camera ${f.properties.camera}` : ' · no camera'}`));
    path.addEventListener('click', () => { state.focus = [z]; renderMapState(); });
    fence.append(path);
    const mid = midpoint(line);
    const out = outward(mid, projection(centroid), 30);
    const label = text('zone-label', out[0], out[1], z.slice(1), 'middle');
    fence.append(label);
    zoneEls.set(z, { path, label, mid });
  }

  state.gates = [];
  for (const f of gj.features.filter((x) => x.properties.kind === 'gate')) {
    const [x, y] = projection(f.geometry.coordinates);
    state.gates.push({ name: f.properties.name, x, y });
    overlay.append(node('rect', { class: 'gate', x: x - 8, y: y - 8, width: 16, height: 16 }));
    const out = outward([x, y], projection(centroid), -34);
    overlay.append(text('gate-label', out[0], out[1], f.properties.name, 'middle'));
  }

  state.cameraEls = new Map();
  for (const f of gj.features.filter((x) => x.properties.kind === 'camera')) {
    const [x, y] = projection(f.geometry.coordinates);
    const ray = node('line', { class: 'camera-ray', x1: x, y1: y, x2: x, y2: y });
    overlay.append(ray);
    overlay.append(node('rect', { class: 'camera', x: x - 9, y: y - 9, width: 18, height: 18, transform: `rotate(45 ${x} ${y})` }));
    overlay.append(text('camera-label', x + 15, y + 6, f.properties.id));
    state.cameraEls.set(f.properties.id, { x, y, ray });
  }
  state.guardLayer = layer('guards');
}

function renderMapState() {
  if (!projection) return;
  const status = state.status || {};
  const zoneClass = new Map();
  const nowMs = status.now || 0;

  for (const [z, s] of Object.entries(status.zoneHealth || {})) {
    if (s === 'DISABLED') zoneClass.set(z, 'disabled');
    else if (s !== 'OK') zoneClass.set(z, 'fault');
  }
  for (const inc of state.incidents.values()) {
    const acked = state.acks[inc.incident_id];
    const age = nowMs - Date.parse(inc.updated_at);
    for (const z of inc.zones) {
      if (inc.classification === 'nuisance') {
        if (age < 120000 && !zoneClass.has(z)) zoneClass.set(z, 'recent');
        continue;
      }
      if (acked) continue;
      const cls = inc.classification === 'sensor_fault' ? (inc.detail?.resolvedAt ? null : 'fault')
        : inc.classification === 'intrusion' ? 'intrusion' : 'review';
      if (!cls) continue;
      const prev = zoneClass.get(z);
      const rank = { recent: 0, disabled: 1, review: 2, fault: 3, intrusion: 4 };
      if (!prev || rank[cls] > rank[prev]) zoneClass.set(z, cls);
    }
  }

  for (const [z, { path, label }] of zoneEls) {
    const cls = zoneClass.get(z);
    path.setAttribute('class', `zone${cls ? ` ${cls}` : ''}${state.focus?.includes(z) ? ' focus' : ''}`);
    label.setAttribute('class', `zone-label${cls && cls !== 'recent' ? ' hot' : ''}`);
  }

  for (const cam of status.cameras || []) {
    const c = state.cameraEls?.get(cam.id);
    const target = cam.zone && zoneEls.get(cam.zone);
    if (!c) continue;
    c.ray.setAttribute('x2', target ? target.mid[0] : c.x);
    c.ray.setAttribute('y2', target ? target.mid[1] : c.y);
  }

  if (state.guardLayer) {
    const byZone = new Map();
    for (const g of status.guards || []) (byZone.get(g.zone) || byZone.set(g.zone, []).get(g.zone)).push(g.tag);
    const nodes = [];
    for (const [z, tags] of byZone) {
      const ze = zoneEls.get(z);
      if (!ze) continue;
      nodes.push(node('circle', { class: 'guard', cx: ze.mid[0], cy: ze.mid[1], r: 10 }));
      nodes.push(text('guard-label', ze.mid[0] + 14, ze.mid[1] - 14, tags.join(' ')));
    }
    state.guardLayer.replaceChildren(...nodes);
  }
}

// ------------------------------------------------------------------ helpers

function siteIso(ms) {
  const sign = state.offset.startsWith('-') ? -1 : 1;
  const [h, m] = state.offset.slice(1).split(':').map(Number);
  return new Date(ms + sign * (h * 60 + m) * 60000).toISOString().slice(0, 19);
}

function compass(deg) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function zonesText(zones) {
  return zones.length > 4 ? `${zones[0]}–${zones.at(-1)} (${zones.length} zones)` : zones.join(', ');
}

function collect(c, out) {
  if (typeof c[0] === 'number') out.push(c);
  else for (const x of c) collect(x, out);
}

function fenceCentroid(gj) {
  const pts = [];
  for (const f of gj.features) if (f.properties.kind === 'fence_zone') collect(f.geometry.coordinates, pts);
  return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
}

function midpoint(line) {
  return [(line[0][0] + line.at(-1)[0]) / 2, (line[0][1] + line.at(-1)[1]) / 2];
}

/** Point `dist` px from p, away from c (negative moves towards c). */
function outward(p, c, dist) {
  const dx = p[0] - c[0];
  const dy = p[1] - c[1];
  const len = Math.hypot(dx, dy) || 1;
  const ax = Math.abs(dx) / len > Math.abs(dy) / len;
  return ax ? [p[0] + Math.sign(dx) * dist, p[1]] : [p[0], p[1] + Math.sign(dy) * dist];
}

function node(name, attrs = {}, content) {
  const n = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (content != null) n.textContent = content;
  return n;
}

function text(cls, x, y, content, anchor = 'start') {
  return node('text', { class: cls, x, y, 'text-anchor': anchor }, content);
}

function el(tag, cls = '', content) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (content != null) n.textContent = content;
  return n;
}

/**
 * Bring an acknowledged card back to "Needs attention" if it has escalated, or
 * if a new alarm has joined it on a zone where every alarm must be seen.
 */
function reopenIfChanged(inc) {
  const ack = state.acks[inc.incident_id];
  if (!ack) return;
  const escalated = RANK[inc.classification] > RANK[ack.classification];
  const newAlarm = inc.zones.some((z) => state.alwaysShown.includes(z)) && inc.alarm_ids.length > ack.alarms;
  if (escalated || newAlarm) {
    delete state.acks[inc.incident_id];
    state.seen.delete(inc.incident_id);
    saveAcks();
  }
}

function loadAcks() {
  try {
    const saved = JSON.parse(localStorage.getItem('northshore.acks') || '{}');
    // Older entries were just the classification: keep them, without an alarm count.
    for (const [id, a] of Object.entries(saved)) if (typeof a === 'string') saved[id] = { classification: a, alarms: Number.MAX_SAFE_INTEGER };
    return saved;
  } catch { return {}; }
}
function saveAcks() {
  try { localStorage.setItem('northshore.acks', JSON.stringify(state.acks)); } catch { /* private mode */ }
}

let audio;
function alertSound(test = false) {
  if (!state.sound && !test) return;
  try {
    audio ||= new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.3, audio.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + (test ? 0.15 : 0.6));
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.7);
  } catch { /* audio not available */ }
}
