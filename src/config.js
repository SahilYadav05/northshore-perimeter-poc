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

export function loadRules(file = process.env.SITE_CONFIG || path.join(root, 'config', 'site.json')) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
