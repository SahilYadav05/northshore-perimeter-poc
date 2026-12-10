import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CameraService, majority } from '../src/cameras/camera-service.js';
import { IncidentSink } from '../src/sink/incident-sink.js';
import { fixtureSite } from './fixtures.js';

const r = (label, confidence) => ({ label, confidence });

test('majority ignores an odd "person" reading among animal readings', () => {
  const m = majority([r('animal', 0.89), r('animal', 0.7), r('person', 0.46), r('animal', 0.82)]);
  assert.equal(m.label, 'animal');
  assert.equal(m.readings, 4);
});

test('majority reports a person seen on most readings', () => {
  assert.equal(majority([r('person', 0.57), r('person', 0.57), r('none', 0.09)]).label, 'person');
});

test('a split person/animal vote is uncertain, not a person', () => {
  const m = majority([r('person', 0.46), r('animal', 0.8), r('person', 0.48), r('animal', 0.75)]);
  assert.equal(m.label, 'uncertain');
});

test('two stray person reads among four animal reads still count as animal', () => {
  const m = majority([r('animal', 0.8), r('person', 0.47), r('animal', 0.85), r('animal', 0.7), r('person', 0.5), r('animal', 0.82)]);
  assert.equal(m.label, 'animal');
});

test('majority falls back to none when nothing is seen consistently', () => {
  assert.equal(majority([r('none', 0.04), r('animal', 0.3), r('none', 0.05), r('none', 0.02)]).label, 'none');
});

function fakeCameraApi({ readings, busyFirst = 1, wrongZoneFirst = 0 }) {
  let busy = busyFirst;
  let wrong = wrongZoneFirst;
  let i = 0;
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push(`${opts.method} ${url.replace('http://sandbox', '')}`);
    const json = (status, body) => ({ status, ok: status < 300, json: async () => body });
    if (url.endsWith('/look')) return json(202, { eta_s: 0.1 });
    if (busy-- > 0) return json(409, { error: 'BUSY' });
    if (wrong-- > 0) return json(200, { cam: 'C5', zone: 'Z14', label: 'none', confidence: 0.1, ts: `w${wrong}` });
    const [label, confidence] = readings[i % readings.length];
    return json(200, { cam: 'C5', zone: 'Z15', label, confidence, ts: `t${i++}` });
  };
  return { fetchImpl, calls };
}

const rules = { camera: { readings: 4, shareForLabel: 0.5, pollIntervalMs: 1, timeoutMs: 2000 } };

test('camera service waits out BUSY, takes several readings and reports the majority', async () => {
  const api = fakeCameraApi({ readings: [['animal', 0.8], ['person', 0.47], ['animal', 0.85], ['animal', 0.7]] });
  const svc = new CameraService({ baseUrl: 'http://sandbox', site: fixtureSite(), rules, fetchImpl: api.fetchImpl, log: {} });
  const res = await svc.request('Z15');
  assert.equal(res.status, 'ok');
  assert.equal(res.camera, 'C5');
  assert.equal(res.label, 'animal');
  assert.equal(res.readings, 4);
});

test('camera service re-points when the camera reports another zone', async () => {
  const api = fakeCameraApi({ readings: [['person', 0.6]], busyFirst: 0, wrongZoneFirst: 1 });
  const svc = new CameraService({ baseUrl: 'http://sandbox', site: fixtureSite(), rules, fetchImpl: api.fetchImpl, log: {} });
  const res = await svc.request('Z15');
  assert.equal(res.label, 'person');
  assert.equal(api.calls.filter((c) => c.endsWith('/look')).length, 2);
});

test('zones without a camera resolve to null straight away', async () => {
  const svc = new CameraService({ baseUrl: 'http://sandbox', site: fixtureSite(), rules, fetchImpl: async () => { throw new Error('no'); }, log: {} });
  assert.equal(await svc.request('Z09'), null);
});

test('sink retries failures and only delivers the newest version of an incident', async () => {
  const delivered = [];
  let failures = 1;
  const fetchImpl = async (url, opts) => {
    if (failures-- > 0) throw new Error('connection reset');
    delivered.push(JSON.parse(opts.body));
    return { ok: true, status: 200, text: async () => '' };
  };
  const sink = new IncidentSink({ url: 'http://sink', fetchImpl, log: {} });
  sink.send({ incident_id: 'inc-1', classification: 'operator_review' });
  sink.send({ incident_id: 'inc-1', classification: 'intrusion' });
  await sink.idle(5000);
  assert.equal(delivered.at(-1).classification, 'intrusion');
  assert.ok(delivered.every((d) => d.incident_id === 'inc-1'));
  assert.equal(sink.stats.failed, 0);
});
