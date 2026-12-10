import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/engine/engine.js';
import { normalize } from '../src/feed/normalize.js';
import { loadRules } from '../src/config.js';
import { fixtureSite, T0, envAlarmA, envAlarmB, envWeather, envTag, envHeartbeatA, envHeartbeatB } from './fixtures.js';

const site = fixtureSite();
const s = (n) => T0 + n * 1000;
const flushMicrotasks = () => new Promise((r) => setImmediate(r));

function harness({ camera = null, rules = loadRules() } = {}) {
  const latest = new Map();
  const posts = [];
  const cameras = camera && { request: async (zone) => ({ status: 'ok', camera: 'C?', zone, ...camera(zone) }) };
  const engine = new Engine({
    site, rules, cameras, runId: 't',
    onIncident: (inc, detail) => { posts.push(structuredClone(inc)); latest.set(inc.incident_id, { ...structuredClone(inc), detail }); },
  });
  const feed = (...envs) => envs.forEach((e) => engine.handle(normalize(e, site)));
  const all = () => [...latest.values()];
  const facing = () => all().filter((i) => i.classification !== 'nuisance');
  return { engine, feed, all, facing, posts };
}

test('a fast run of strong hits is an intrusion even when the camera sees nobody', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.03 }) });
  h.feed(envWeather(s(0), 6, 20));
  h.feed(envAlarmB(s(10), 'E-06', 0.80), envAlarmB(s(17), 'E-06', 0.88));
  await flushMicrotasks();
  assert.equal(h.facing()[0]?.classification, 'operator_review', 'two strong hits warn the operator straight away');
  h.feed(envAlarmB(s(24), 'E-06', 0.76));
  await flushMicrotasks();
  const inc = h.facing()[0];
  assert.equal(inc.classification, 'intrusion');
  assert.equal(inc.cause, 'unknown');
  assert.deepEqual(inc.zones, ['Z24']);
  assert.equal(inc.alarm_ids.length, 3);
  assert.match(inc.summary, /sees nobody/);
});

test('camera confirming a person on a burst sets the cause to person', async () => {
  const h = harness({ camera: () => ({ label: 'person', confidence: 0.57 }) });
  h.feed(envAlarmA(s(0), 12, 74), envAlarmA(s(8), 12, 86), envAlarmA(s(16), 12, 79));
  await flushMicrotasks();
  h.feed(envAlarmA(s(24), 12, 81));
  await flushMicrotasks();
  const inc = h.facing()[0];
  assert.equal(inc.classification, 'intrusion');
  assert.equal(inc.cause, 'person');
  assert.equal(inc.camera.label, 'person');
});

test('wind gusts shaking several zones at once are held back as weather', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.05 }) });
  h.feed(envWeather(s(0), 35, 58));
  h.feed(envAlarmA(s(5), 10, 50), envAlarmA(s(6), 11, 55), envAlarmA(s(7), 12, 60), envAlarmA(s(8), 13, 45));
  h.feed(envWeather(s(30), 35, 55));
  await flushMicrotasks();
  assert.equal(h.facing().length, 0);
  assert.ok(h.all().every((i) => i.cause === 'weather'));
});

test('a strong hit where a guard tag is heard is put down to the patrol', async () => {
  const h = harness({ camera: () => ({ label: 'person', confidence: 0.6 }) });
  h.feed(envTag(s(0), 'G-01', 7), envAlarmA(s(5), 7, 45), envTag(s(15), 'G-01', 7), envWeather(s(30), 5, 10));
  await flushMicrotasks();
  assert.equal(h.facing().length, 0);
  assert.equal(h.all()[0].cause, 'patrol');
});

test('a tag the site never issued does not explain an alarm', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.05 }) });
  h.feed(envTag(s(0), 'G-99', 7), envAlarmA(s(5), 7, 70), envWeather(s(30), 5, 10));
  await flushMicrotasks();
  assert.equal(h.facing()[0]?.classification, 'operator_review');
});

test('alerts name the nearest guard heard on the fence', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.05 }) });
  h.feed(envTag(s(0), 'G-02', 18), envTag(s(0), 'G-05', 30), envAlarmA(s(10), 12, 80), envAlarmA(s(17), 12, 85), envAlarmA(s(24), 12, 82));
  await flushMicrotasks();
  const guard = h.facing()[0].detail.nearestGuard;
  assert.equal(guard.tag, 'G-02');
  assert.equal(guard.zonesAway, 6);
});

test('an unexplained hit is checked on camera: animal is held back, person is raised', async () => {
  const animal = harness({ camera: () => ({ label: 'animal', confidence: 0.85 }) });
  animal.feed(envAlarmA(s(0), 15, 75), envWeather(s(15), 5, 10));
  await flushMicrotasks();
  assert.equal(animal.facing().length, 0);
  assert.equal(animal.all()[0].cause, 'animal');

  const person = harness({ camera: () => ({ label: 'person', confidence: 0.6 }) });
  person.feed(envAlarmA(s(0), 15, 40), envWeather(s(15), 5, 10));
  await flushMicrotasks();
  assert.equal(person.facing()[0].classification, 'intrusion');
  assert.equal(person.facing()[0].cause, 'person');
});

test('a vehicle on camera at a weak unexplained alarm is shown as a check', async () => {
  const h = harness({ camera: () => ({ label: 'vehicle', confidence: 0.7 }) });
  h.feed(envAlarmA(s(0), 15, 30), envWeather(s(15), 5, 10));
  await flushMicrotasks();
  const [inc] = h.facing();
  assert.equal(inc?.classification, 'operator_review');
  assert.deepEqual(inc.camera, { id: 'C?', label: 'vehicle', confidence: 0.7 });
  assert.match(inc.summary, /vehicle/i);
});

test('an unsure camera sends the alarm to the operator as a check, never an intrusion', async () => {
  const h = harness({ camera: () => ({ label: 'uncertain', confidence: 0.6, counts: { person: 2, animal: 2 }, readings: 4 }) });
  h.feed(envAlarmA(s(0), 15, 75), envWeather(s(15), 5, 10));
  await flushMicrotasks();
  const inc = h.facing()[0];
  assert.equal(inc.classification, 'operator_review');
  assert.equal(inc.camera, undefined, 'uncertain is not a valid camera label for the sink');
  assert.match(inc.detail.reason, /unsure/);
});

test('a single weak unexplained hit with nothing on camera is not raised', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.04 }) });
  h.feed(envAlarmA(s(0), 30, 12), envWeather(s(15), 5, 10));
  await flushMicrotasks();
  assert.equal(h.facing().length, 0);
  assert.equal(h.all()[0].cause, 'unknown');
});

test('a strong hit on a zone no camera covers goes to the operator for review', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.04 }) });
  h.feed(envAlarmA(s(0), 9, 72), envWeather(s(15), 5, 10));
  await flushMicrotasks();
  const inc = h.facing()[0];
  assert.equal(inc.classification, 'operator_review');
  assert.match(inc.summary, /No camera covers Z09/);
});

test('an intrusion is never downgraded once raised', async () => {
  const h = harness({ camera: () => ({ label: 'animal', confidence: 0.9 }) });
  h.feed(envAlarmA(s(0), 12, 80), envAlarmA(s(7), 12, 85), envAlarmA(s(14), 12, 82));
  await flushMicrotasks();
  h.feed(envWeather(s(60), 5, 10));
  await flushMicrotasks();
  assert.ok(h.posts.filter((p) => p.zones[0] === 'Z12').at(-1).classification === 'intrusion');
});

test('a zone that stops responding is a sensor fault, updated when it recovers', () => {
  const h = harness();
  h.feed(envHeartbeatA(s(0), { 3: 'OK' }), envHeartbeatA(s(10), { 3: 'NO_RESP' }), envHeartbeatA(s(20), { 3: 'NO_RESP' }));
  assert.equal(h.facing()[0].classification, 'sensor_fault');
  assert.deepEqual(h.facing()[0].zones, ['Z03']);
  h.feed(envHeartbeatA(s(400), { 3: 'OK' }));
  assert.match(h.facing()[0].summary, /Recovered/);
});

test('an alarm from a zone disabled for maintenance is shown as a check', () => {
  const h = harness();
  h.feed(envHeartbeatA(s(0), { 5: 'DISABLED' }), envAlarmA(s(5), 5, 30), envWeather(s(30), 5, 10));
  const inc = h.facing()[0];
  assert.equal(inc?.classification, 'operator_review');
  assert.match(inc.summary, /disabled for maintenance/);
});

test('a controller that goes silent is a sensor fault covering all its zones', () => {
  const h = harness();
  h.feed(envHeartbeatA(s(0), { 1: 'OK' }), envWeather(s(60), 5, 10));
  const fault = h.facing()[0];
  assert.equal(fault.classification, 'sensor_fault');
  assert.equal(fault.zones.length, 24);
});

test('both controllers silent from the start of the night are sensor faults', () => {
  const h = harness();
  for (let t = 0; t <= 180; t += 60) h.feed(envWeather(s(t), 5, 10)); // three minutes of weather, no heartbeats
  const faults = h.facing().filter((i) => i.classification === 'sensor_fault');
  assert.deepEqual(faults.map((f) => f.zones.length).sort((a, b) => a - b), [8, 24]);
  assert.ok(faults.every((f) => /sent no heartbeat at all/.test(f.summary)));
});

test('a camera answer that comes long after a single hit does not make it an intrusion', async () => {
  let answer;
  const cameras = { request: (zone) => new Promise((r) => { answer = () => r({ status: 'ok', camera: 'C4', zone, label: 'person', confidence: 0.6, readings: 6 }); }) };
  const posts = [];
  const engine = new Engine({ site, rules: loadRules(), cameras, runId: 't', onIncident: (inc) => posts.push(structuredClone(inc)) });
  const feed = (...envs) => envs.forEach((e) => engine.handle(normalize(e, site)));
  feed(envHeartbeatA(s(0), { 1: 'OK' }), envHeartbeatB(s(0), { 'E-01': 'ok' }));
  feed(envAlarmA(s(1), 12, 30), envWeather(s(15), 5, 10)); // single weak hit, camera requested
  for (let t = 20; t <= 180; t += 10) feed(envHeartbeatA(s(t), { 1: 'OK' }), envHeartbeatB(s(t), { 'E-01': 'ok' }));
  answer(); // "person", almost three feed minutes after the hit
  await flushMicrotasks();
  const z12 = posts.filter((p) => p.zones[0] === 'Z12').at(-1);
  assert.equal(z12.classification, 'nuisance');
  assert.ok(!posts.some((p) => p.classification === 'intrusion'));
});

test('a controller fault never claims an alarm as its evidence', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.05 }) });
  for (let t = 0; t <= 30; t += 10) h.feed(envHeartbeatA(s(t), { 1: 'OK' })); // B never heard
  h.feed(envAlarmA(s(36), 1, 30)); // this alarm is the message that trips B's timeout
  h.feed(envWeather(s(50), 5, 10));
  await flushMicrotasks();
  const fault = h.all().find((i) => i.classification === 'sensor_fault');
  assert.ok(fault, 'controller B is flagged');
  const alarmId = h.all().find((i) => i.zones[0] === 'Z01' && i.classification !== 'sensor_fault').alarm_ids[0];
  assert.ok(!fault.alarm_ids.includes(alarmId));
});

test('every incident update carries a higher version than the one before', async () => {
  const versions = [];
  const engine = new Engine({ site, rules: loadRules(), runId: 't', cameras: { request: async (zone) => ({ status: 'ok', camera: 'C?', zone, label: 'none', confidence: 0.05 }) },
    onIncident: (inc, detail) => versions.push([inc.incident_id, inc.updated_at, inc.alarm_ids.length, detail.version]) });
  const feed = (...envs) => envs.forEach((e) => engine.handle(normalize(e, site)));
  feed(envWeather(s(0), 35, 58));
  feed(envAlarmA(s(1), 12, 50), envAlarmA(s(2), 13, 50), envAlarmA(s(3), 14, 50), envWeather(s(15), 35, 58));
  feed(envAlarmA(s(20), 12, 50), envAlarmA(s(21), 13, 50), envAlarmA(s(22), 14, 50), envWeather(s(33), 35, 58));
  await flushMicrotasks();
  engine.sendPending();
  const v = versions.map((x) => x[3]);
  assert.ok(v.every((x, i) => i === 0 || x > v[i - 1]), `versions must increase: ${v}`);
});

test('a controller that never sends a heartbeat is a sensor fault, cleared when it starts', () => {
  const h = harness();
  for (let t = 0; t <= 80; t += 10) h.feed(envHeartbeatA(s(t), { 1: 'OK' })); // A healthy, B never heard
  const faults = h.facing().filter((i) => i.classification === 'sensor_fault');
  assert.equal(faults.length, 1);
  assert.equal(faults[0].zones.length, 8, 'all of controller B\'s zones');
  assert.match(faults[0].summary, /controller B has sent no heartbeat/);
  assert.equal(faults[0].alarm_ids.length, 1);

  h.feed(envHeartbeatB(s(90), { 'E-01': 'ok' }));
  assert.match(h.all().find((i) => i.classification === 'sensor_fault').summary, /Recovered/);
});

test('an alarm regrouped from weather into a possible intrusion leaves an honest empty record', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.05 }) });
  h.feed(envWeather(s(0), 40, 50));
  h.feed(envAlarmA(s(1), 10, 60), envAlarmA(s(2), 11, 60), envAlarmA(s(3), 12, 60));
  h.feed(envWeather(s(13.5), 40, 50)); // settles all three as wind
  await flushMicrotasks();
  const weatherZ12 = h.all().find((i) => i.zones[0] === 'Z12');
  assert.equal(weatherZ12.cause, 'weather');

  h.feed(envAlarmA(s(14), 12, 75)); // a second strong hit on Z12: early warning takes the first one with it
  await flushMicrotasks();
  h.engine.flush();
  await flushMicrotasks();

  const emptied = h.all().find((i) => i.incident_id === weatherZ12.incident_id);
  assert.deepEqual(emptied.alarm_ids, []);
  assert.match(emptied.summary, /regrouped into a possible intrusion/);
  const ids = h.all().flatMap((i) => i.alarm_ids);
  assert.equal(ids.length, new Set(ids).size, 'every alarm in exactly one incident');
  assert.ok(h.facing().some((i) => i.zones[0] === 'Z12' && i.alarm_ids.length === 2));
});

test('a reconnect that skips feed time does not look like silent controllers', () => {
  const h = harness();
  h.feed(envHeartbeatA(s(0), { 1: 'OK' }), envHeartbeatB(s(0), { 'E-01': 'ok' }));
  h.engine.feedResumed(); // the live stream resumes 60 s later in feed time
  h.feed(envWeather(s(60), 5, 10));
  assert.equal(h.facing().length, 0, 'no false sensor fault from the gap');

  // A controller that really stays silent is still caught after the timeout.
  h.feed(envHeartbeatA(s(70), { 1: 'OK' }), envWeather(s(100), 5, 10));
  const faults = h.facing().filter((i) => i.classification === 'sensor_fault');
  assert.equal(faults.length, 1);
  assert.match(faults[0].summary, /controller B/);
});

test('throttled updates are sent when the feed goes quiet', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.05 }) });
  h.feed(envWeather(s(0), 35, 58));
  h.feed(envAlarmA(s(1), 12, 50), envAlarmA(s(2), 13, 50), envAlarmA(s(3), 14, 50));
  h.feed(envWeather(s(15), 35, 58));
  h.feed(envAlarmA(s(20), 12, 50), envAlarmA(s(21), 13, 50), envAlarmA(s(22), 14, 50));
  h.feed(envWeather(s(33), 35, 58)); // settles the second gust, inside the 30 s throttle
  await flushMicrotasks();
  const lastPosted = () => h.posts.filter((p) => p.zones[0] === 'Z12').at(-1).alarm_ids.length;
  assert.equal(lastPosted(), 1, 'second alarm is held back by the throttle');
  h.engine.sendPending();
  assert.equal(lastPosted(), 2);
});

test('an alarm in the last seconds before the feed ends is still classified and sent', async () => {
  // Z23 is a tank-farm zone (controller B, E-05): this alarm must reach the operator.
  const atEnd = harness({ camera: () => ({ label: 'none', confidence: 0.05 }) });
  atEnd.feed(envWeather(s(0), 5, 10), envAlarmB(s(5), 'E-05', 0.2));
  await flushMicrotasks();
  assert.equal(atEnd.all().length, 0, 'still settling: nothing decided yet');
  atEnd.engine.flush();
  await flushMicrotasks();
  assert.deepEqual(atEnd.facing().map((i) => [i.zones[0], i.classification]), [['Z23', 'operator_review']]);

  // Same when the live feed just goes quiet instead of ending.
  const quiet = harness({ camera: () => ({ label: 'none', confidence: 0.05 }) });
  quiet.feed(envWeather(s(0), 5, 10), envAlarmB(s(5), 'E-05', 0.2));
  quiet.engine.sendPending();
  await flushMicrotasks();
  assert.deepEqual(quiet.facing().map((i) => i.zones[0]), ['Z23']);
  assert.ok(quiet.posts.some((p) => p.alarm_ids.length === 1), 'posted to the sink');
});

test('every alarm ends up in exactly one incident', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.04 }) });
  h.feed(envWeather(s(0), 35, 58));
  h.feed(envAlarmA(s(1), 12, 50), envAlarmA(s(2), 13, 50), envAlarmA(s(3), 14, 50));
  h.feed(envAlarmA(s(40), 12, 80), envAlarmA(s(47), 12, 85), envAlarmA(s(54), 12, 82));
  h.feed(envTag(s(60), 'G-02', 20), envAlarmB(s(62), 'E-02', 0.3));
  h.feed(envWeather(s(400), 5, 10));
  await flushMicrotasks();
  h.engine.flush();
  const ids = h.all().filter((i) => i.classification !== 'sensor_fault').flatMap((i) => i.alarm_ids);
  assert.equal(ids.length, 7);
  assert.equal(new Set(ids).size, 7);
});

test('tank-farm zones Z19-Z23 show every alarm, labelled with the likely cause', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.05 }) });
  h.feed(envTag(s(0), 'G-03', 20), envAlarmB(s(5), 'E-02', 0.3), envWeather(s(30), 5, 10));
  await flushMicrotasks();
  const inc = h.facing()[0];
  assert.equal(inc?.classification, 'operator_review');
  assert.equal(inc.cause, 'patrol');
  assert.deepEqual(inc.zones, ['Z20']);
  assert.match(inc.detail.reason, /insurer/);
});

test('a guard on camera in a tank-farm zone is a check, not an intrusion', async () => {
  const h = harness({ camera: () => ({ label: 'person', confidence: 0.6 }) });
  h.feed(envTag(s(0), 'G-01', 22), envAlarmB(s(5), 'E-04', 0.4), envTag(s(15), 'G-01', 22), envWeather(s(30), 5, 10));
  await flushMicrotasks();
  const inc = h.facing()[0];
  assert.equal(inc.classification, 'operator_review');
  assert.equal(inc.cause, 'patrol');
  assert.match(inc.detail.reason, /probably the guard/);
});

test('a person on camera in a tank-farm zone with no guard nearby is an intrusion', async () => {
  const h = harness({ camera: () => ({ label: 'person', confidence: 0.6 }) });
  h.feed(envAlarmB(s(5), 'E-04', 0.4), envWeather(s(30), 5, 10));
  await flushMicrotasks();
  assert.equal(h.facing()[0].classification, 'intrusion');
});

test('a zone added to the always-shown list while running applies to the next alarm', async () => {
  const h = harness({ camera: () => ({ label: 'none', confidence: 0.04 }) });
  h.feed(envAlarmA(s(0), 30, 12), envWeather(s(15), 5, 10));
  await flushMicrotasks();
  assert.equal(h.facing().length, 0, 'a weak hit is held back under the shipped rules');

  const rules = structuredClone(loadRules());
  rules.alwaysEscalate.zones.push('Z30');
  h.engine.setRules(rules);
  h.feed(envAlarmA(s(300), 30, 12), envWeather(s(315), 5, 10));
  await flushMicrotasks();
  // (This synthetic feed has no controller heartbeats, so ignore the sensor faults that raises.)
  const alarms = h.facing().filter((i) => i.classification !== 'sensor_fault');
  assert.deepEqual(alarms.map((i) => [i.zones[0], i.classification]), [['Z30', 'operator_review']]);
});

test('zones on the always-escalate list reach the operator even in a gale', async () => {
  const rules = loadRules();
  rules.alwaysEscalate.zones = ['Z11'];
  const h = harness({ rules, camera: () => ({ label: 'none', confidence: 0.05 }) });
  h.feed(envWeather(s(0), 35, 58));
  h.feed(envAlarmA(s(5), 10, 50), envAlarmA(s(6), 11, 30), envAlarmA(s(7), 12, 60));
  h.feed(envWeather(s(30), 35, 55));
  await flushMicrotasks();
  assert.deepEqual(h.facing().map((i) => i.zones[0]), ['Z11']);
});
