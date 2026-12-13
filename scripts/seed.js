'use strict';
/**
 * Applies database/seeds/*.sql in filename order. Seeds are written to be
 * idempotent (existence checks / ON CONFLICT), so no bookkeeping is needed.
 *
 * Usage: node scripts/seed.js
 */
const fs = require('fs');
const path = require('path');
const { loadEnv, REPO_ROOT } = require('./lib/env');
const { runSqlScript } = require('./lib/pg');

loadEnv();

const seedsDir = path.join(REPO_ROOT, 'database', 'seeds');
const files = fs.readdirSync(seedsDir).filter((f) => f.endsWith('.sql')).sort();

for (const file of files) {
  const sql = fs.readFileSync(path.join(seedsDir, file), 'utf8');
  const result = runSqlScript(sql);
  if (!result.ok) {
    console.error(`  FAILED  ${file}`);
    console.error(result.stderr);
    process.exit(1);
  }
  console.log(`  seeded  ${file}`);
}
console.log('Done.');
