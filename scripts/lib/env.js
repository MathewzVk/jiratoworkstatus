'use strict';
// Minimal .env loader — no external dependencies.
// Values already present in process.env take precedence over the file.

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function loadEnv() {
  const envPath = path.join(REPO_ROOT, '.env');
  if (!fs.existsSync(envPath)) return {};
  const values = {};
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return values;
}

function requireEnv(...keys) {
  const missing = keys.filter((k) => !process.env[k] || process.env[k].startsWith('REPLACE_ME') || process.env[k].startsWith('CHANGE_ME'));
  if (missing.length) {
    console.error(`Missing or placeholder environment values: ${missing.join(', ')}`);
    console.error('Copy .env.example to .env and fill in real values.');
    process.exit(1);
  }
}

module.exports = { loadEnv, requireEnv, REPO_ROOT };
