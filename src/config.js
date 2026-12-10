// Runtime settings come from the environment (the evaluators set their own);
// site rules and tuning come from config/site.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value.replace(/\/$/, '');
}

export function loadSettings() {
  const sandboxUrl = required('SANDBOX_URL');
  return {
    sandboxUrl,
    sinkUrl: required('INCIDENT_SINK_URL'),
    port: Number(process.env.PORT || 8080),
    // Defaults to the live stream; point at /v1/history?... to rehearse a past night.
    feedPath: process.env.FEED_PATH || '/v1/stream',
  };
}

export const defaultRulesFile = () => process.env.SITE_CONFIG || path.join(root, 'config', 'site.json');

export function loadRules(file = defaultRulesFile()) {
  return validateRules(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// Numeric settings every rule set must have. A typo in a live edit should be
// refused, not quietly turn a threshold into undefined.
const REQUIRED_NUMBERS = {
  burst: ['minAlarms', 'windowSec', 'maxGapSec', 'minMedianLevel'],
  earlyWarning: ['minAlarms', 'windowSec', 'minLevel'],
  episode: ['gapSec', 'settleSec'],
  patrol: ['sameZoneWindowSec', 'adjacentZoneWindowSec'],
  weather: ['gustKmh', 'simultaneousWindowSec', 'minOtherZones', 'rainMmH', 'rainMaxLevel'],
  camera: ['readings', 'shareForLabel', 'pollIntervalMs', 'timeoutMs'],
  review: ['singleAlarmLevel', 'repeatCount'],
  health: ['heartbeatTimeoutSec'],
};
const ZONE = /^Z\d{2}$/;

/** @returns the rules unchanged, or throws listing every problem found */
export function validateRules(rules) {
  const problems = [];
  for (const [section, keys] of Object.entries(REQUIRED_NUMBERS)) {
    if (!rules?.[section] || typeof rules[section] !== 'object') { problems.push(`missing section "${section}"`); continue; }
    for (const k of keys) if (!Number.isFinite(rules[section][k])) problems.push(`${section}.${k} must be a number`);
  }
  const tags = rules?.patrol?.knownTags;
  if (tags !== undefined && !(Array.isArray(tags) && tags.every((t) => typeof t === 'string'))) problems.push('patrol.knownTags must be a list of tag names');
  const zones = rules?.alwaysEscalate?.zones;
  if (zones !== undefined && !(Array.isArray(zones) && zones.every((z) => ZONE.test(z)))) problems.push('alwaysEscalate.zones must be a list like ["Z19", "Z20"]');
  const disabled = rules?.health?.disabledZoneAlarms;
  if (disabled !== undefined && !['operator_review', 'nuisance'].includes(disabled)) problems.push('health.disabledZoneAlarms must be "operator_review" or "nuisance"');
  if (problems.length) throw new Error(`invalid site rules: ${problems.join('; ')}`);
  return rules;
}

/**
 * Re-read the rules file whenever it changes, so a site change phoned in during
 * the night takes effect within seconds and without a restart. Polls (rather than
 * fs.watch) so it also works on files mounted into a container. A broken edit is
 * logged and the rules in force are kept.
 * @returns {() => void} stop watching
 */
export function watchRules(file, onChange, { log = console, intervalMs = 1000 } = {}) {
  const listener = (curr, prev) => {
    if (curr.mtimeMs === prev.mtimeMs && curr.size === prev.size) return;
    try {
      onChange(loadRules(file));
    } catch (err) {
      log.warn(`[rules] ${path.basename(file)} not applied, keeping the rules in force: ${err.message}`);
    }
  };
  fs.watchFile(file, { interval: intervalMs }, listener);
  return () => fs.unwatchFile(file, listener);
}

/** Top-level sections whose contents differ between two rule sets (for the log). */
export function changedSections(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => !k.startsWith('_') && JSON.stringify(before[k]) !== JSON.stringify(after[k]));
}
