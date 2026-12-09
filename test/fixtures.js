// Small synthetic site: a loop of 32 zones like Plant 2, Z19-Z26 on controller B.
import { buildSite } from '../src/site.js';

export function fixtureSite() {
  const features = [];
  for (let n = 1; n <= 32; n++) {
    const zone = `Z${String(n).padStart(2, '0')}`;
    const onB = n >= 19 && n <= 26;
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[n, 0], [n + 1, 0]] },
      properties: {
        kind: 'fence_zone', zone, side: 'test',
        controller: onB ? 'B' : 'A',
        controller_ref: onB ? `E-${String(n - 18).padStart(2, '0')}` : String(n),
        camera: n === 9 ? null : 'C1',
      },
    });
  }
  const cameras = [
    { id: 'C4', covers: ['Z10', 'Z11', 'Z12', 'Z13'] },
    { id: 'C5', covers: ['Z14', 'Z15', 'Z16', 'Z17'] },
    { id: 'C7', covers: ['Z22', 'Z23', 'Z24', 'Z25', 'Z26'] },
  ];
  return buildSite({ type: 'FeatureCollection', features }, cameras);
}

let seq = 0;
const iso = (t) => new Date(t).toISOString().replace('Z', '+00:00');
export const T0 = Date.parse('2026-12-06T19:00:00Z'); // 00:30 IST

export function envAlarmA(t, zone, level) {
  return { id: `m-${++seq}`, gw_ts: iso(t), src: 'pids', msg: { ctrl: 'A', type: 'ALARM', zone, level, ts: iso(t - 190000) } };
}
export function envAlarmB(t, ref, intensity) {
  return { id: `m-${++seq}`, gw_ts: iso(t), src: 'pids', msg: { controller: 'B', event: 'alm', zone_id: ref, intensity, time: Math.floor(t / 1000) } };
}
export function envWeather(t, wind, gust, rain = 0, dir = 0) {
  return { id: `m-${++seq}`, gw_ts: iso(t), src: 'weather', msg: { ts: iso(t), wind_kmh: wind, gust_kmh: gust, dir_deg: dir, rain_mm_h: rain } };
}
export function envTag(t, tag, readerNum) {
  return { id: `m-${++seq}`, gw_ts: iso(t), src: 'ble', msg: { ts: iso(t), tag, reader: `R-${String(readerNum).padStart(2, '0')}`, rssi: -65 } };
}
export function envHeartbeatA(t, zones) {
  return { id: `m-${++seq}`, gw_ts: iso(t), src: 'pids', msg: { ctrl: 'A', type: 'HEARTBEAT', ts: iso(t - 190000), zones } };
}
export function envHeartbeatB(t, status) {
  return { id: `m-${++seq}`, gw_ts: iso(t), src: 'pids', msg: { controller: 'B', event: 'hb', time: Math.floor(t / 1000), status } };
}
