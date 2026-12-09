import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../src/feed/normalize.js';
import { fixtureSite, T0, envAlarmA, envAlarmB, envHeartbeatA, envHeartbeatB, envTag, envWeather } from './fixtures.js';

const site = fixtureSite();

test('controller A alarm maps to site zone and keeps 0-100 level', () => {
  const e = normalize(envAlarmA(T0, 12, 74), site);
  assert.equal(e.kind, 'alarm');
  assert.equal(e.zone, 'Z12');
  assert.equal(e.level, 74);
  assert.equal(e.controller, 'A');
});

test('alarm time is the gateway time, not the slow controller A clock', () => {
  const e = normalize(envAlarmA(T0, 12, 74), site);
  assert.equal(e.t, T0);
  assert.equal(T0 - e.deviceTime, 190000);
});

test('controller B alarm: E-04 is Z22 and intensity 0-1 becomes 0-100', () => {
  const e = normalize(envAlarmB(T0, 'E-04', 0.83), site);
  assert.equal(e.kind, 'alarm');
  assert.equal(e.zone, 'Z22');
  assert.equal(e.level, 83);
});

test('heartbeats from both controllers map zone states onto site zones', () => {
  const a = normalize(envHeartbeatA(T0, { 3: 'NO_RESP', 4: 'OK', 5: 'DISABLED' }), site);
  assert.deepEqual(a.states, { Z03: 'NO_RESP', Z04: 'OK', Z05: 'DISABLED' });
  const b = normalize(envHeartbeatB(T0, { 'E-01': 'ok', 'E-02': 'fault' }), site);
  assert.deepEqual(b.states, { Z19: 'OK', Z20: 'FAULT' });
});

test('patrol tag reader R-07 is zone Z07', () => {
  const e = normalize(envTag(T0, 'G-01', 7), site);
  assert.equal(e.kind, 'tag');
  assert.equal(e.zone, 'Z07');
});

test('weather fields are carried through', () => {
  const e = normalize(envWeather(T0, 31, 52, 2, 340), site);
  assert.deepEqual([e.windKmh, e.gustKmh, e.rainMmH, e.dirDeg], [31, 52, 2, 340]);
});

test('unknown zones and malformed envelopes are reported, not thrown', () => {
  assert.equal(normalize(envAlarmB(T0, 'E-99', 0.5), site).kind, 'unknown');
  assert.equal(normalize({ nope: true }, site).kind, 'unknown');
  assert.equal(normalize({ id: 'x', gw_ts: new Date(T0).toISOString(), src: 'radar', msg: {} }, site).kind, 'unknown');
});
