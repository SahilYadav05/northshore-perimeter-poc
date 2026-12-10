import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRules, validateRules, watchRules, changedSections } from '../src/config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('the shipped site rules are valid', () => {
  assert.doesNotThrow(() => loadRules());
});

test('a rules file with a typo is refused, naming the problem', () => {
  const rules = structuredClone(loadRules());
  rules.burst.minAlarms = '3';
  delete rules.weather;
  rules.alwaysEscalate.zones = ['Z19', 'zone 9'];
  assert.throws(() => validateRules(rules), (err) =>
    /burst\.minAlarms must be a number/.test(err.message)
    && /missing section "weather"/.test(err.message)
    && /alwaysEscalate\.zones/.test(err.message));
});

test('changedSections names only the sections that differ', () => {
  const a = loadRules();
  const b = structuredClone(a);
  b.alwaysEscalate.zones = [...b.alwaysEscalate.zones, 'Z09'];
  assert.deepEqual(changedSections(a, b), ['alwaysEscalate']);
});

test('an edited rules file is picked up, and a broken edit keeps the rules in force', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));
  const file = path.join(dir, 'site.json');
  const base = loadRules();
  fs.writeFileSync(file, JSON.stringify(base));

  const applied = [];
  const warnings = [];
  const stop = watchRules(file, (r) => applied.push(r), { intervalMs: 20, log: { warn: (m) => warnings.push(m) } });
  try {
    await sleep(60);
    const next = structuredClone(base);
    next.alwaysEscalate.zones = ['Z09'];
    fs.writeFileSync(file, JSON.stringify(next, null, 2));
    for (let i = 0; i < 50 && !applied.length; i++) await sleep(20);
    assert.deepEqual(applied.at(-1)?.alwaysEscalate.zones, ['Z09']);

    const count = applied.length;
    fs.writeFileSync(file, '{ "burst": ');
    for (let i = 0; i < 50 && !warnings.length; i++) await sleep(20);
    assert.equal(applied.length, count, 'a broken file must not be applied');
    assert.match(warnings[0], /keeping the rules in force/);
  } finally {
    stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
