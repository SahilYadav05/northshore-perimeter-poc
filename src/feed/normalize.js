// Turns gateway envelopes into one internal event shape.
//
// Controller A follows the PZ-400 v1.2 protocol: {ctrl, type, zone, level 0-100, ts}.
// Controller B (added later on the east fence) sends a different format:
// {controller, event: 'alm'|'hb', zone_id: 'E-04', intensity 0-1, time: epoch seconds}.
// Controller A's clock runs a few minutes slow, so every decision uses the
// gateway receive time (gw_ts); device time is kept for reference only.
import { zoneFor } from '../site.js';

const isOk = (s) => /^ok$/i.test(String(s));

/**
 * @returns {object} one of
 *   {kind:'alarm', id, t, zone, level, controller, deviceTime}
 *   {kind:'heartbeat', id, t, controller, states: {Z01:'OK',...}, deviceTime}
 *   {kind:'weather', id, t, windKmh, gustKmh, dirDeg, rainMmH}
 *   {kind:'tag', id, t, tag, zone, rssi}
 *   {kind:'unknown', id, t, reason, raw}
 */
export function normalize(envelope, site) {
  const id = envelope?.id;
  const t = Date.parse(envelope?.gw_ts);
  const msg = envelope?.msg;
  if (!id || !Number.isFinite(t) || !msg || typeof msg !== 'object') {
    return { kind: 'unknown', id, t, reason: 'malformed envelope', raw: envelope };
  }

  switch (envelope.src) {
    case 'pids': return normalizePids(id, t, msg, site, envelope);
    case 'weather':
      return {
        kind: 'weather', id, t,
        windKmh: Number(msg.wind_kmh), gustKmh: Number(msg.gust_kmh),
        dirDeg: Number(msg.dir_deg), rainMmH: Number(msg.rain_mm_h),
      };
    case 'ble': {
      const zone = readerZone(msg.reader, site);
      if (!zone) return { kind: 'unknown', id, t, reason: `unknown reader ${msg.reader}`, raw: envelope };
      return { kind: 'tag', id, t, tag: msg.tag, zone, rssi: Number(msg.rssi) };
    }
    default:
      return { kind: 'unknown', id, t, reason: `unknown source ${envelope.src}`, raw: envelope };
  }
}

function normalizePids(id, t, msg, site, raw) {
  // Format A (documented v1.2)
  if (msg.ctrl) {
    const controller = msg.ctrl;
    const type = String(msg.type).toUpperCase();
    if (type === 'ALARM') {
      const zone = zoneFor(site, controller, msg.zone);
      if (!zone) return { kind: 'unknown', id, t, reason: `unknown zone ${controller}:${msg.zone}`, raw };
      return { kind: 'alarm', id, t, zone, level: clampLevel(Number(msg.level)), controller, deviceTime: Date.parse(msg.ts) };
    }
    if (type === 'HEARTBEAT') {
      return { kind: 'heartbeat', id, t, controller, states: mapStates(site, controller, msg.zones), deviceTime: Date.parse(msg.ts) };
    }
    return { kind: 'unknown', id, t, reason: `unknown controller A type ${msg.type}`, raw };
  }

  // Format B (east controller, undocumented)
  if (msg.controller) {
    const controller = msg.controller;
    const event = String(msg.event).toLowerCase();
    const deviceTime = Number(msg.time) * 1000;
    if (event === 'alm') {
      const zone = zoneFor(site, controller, msg.zone_id);
      if (!zone) return { kind: 'unknown', id, t, reason: `unknown zone ${controller}:${msg.zone_id}`, raw };
      return { kind: 'alarm', id, t, zone, level: clampLevel(Number(msg.intensity) * 100), controller, deviceTime };
    }
    if (event === 'hb') {
      return { kind: 'heartbeat', id, t, controller, states: mapStates(site, controller, msg.status), deviceTime };
    }
    return { kind: 'unknown', id, t, reason: `unknown controller B event ${msg.event}`, raw };
  }

  return { kind: 'unknown', id, t, reason: 'unrecognised pids message', raw };
}

function mapStates(site, controller, states = {}) {
  const out = {};
  for (const [ref, state] of Object.entries(states)) {
    const zone = zoneFor(site, controller, ref);
    if (zone) out[zone] = isOk(state) ? 'OK' : String(state).toUpperCase();
  }
  return out;
}

function readerZone(reader, site) {
  const m = /^R-(\d{1,2})$/.exec(String(reader));
  if (!m) return null;
  const zone = `Z${m[1].padStart(2, '0')}`;
  return site.zones.has(zone) ? zone : null;
}

function clampLevel(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}
