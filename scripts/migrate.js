'use strict';
/**
 * Applies database/migrations/*.sql in filename order to the app database.
 *
 * Each migration is applied inside a single transaction together with its
 * schema_migrations bookkeeping insert, so a migration either fully applies
 * or not at all. The bookkeeping table itself is created by migration 001;
 * before that, the "already applied?" probe fails and is treated as
 * not-applied.
 *
 * Usage: node scripts/migrate.js
 */
const fs = require('fs');
const path = require('path');
const { loadEnv, REPO_ROOT } = require('./lib/env');
const { runSql, runSqlScript, sqlLiteral } = require('./lib/pg');

loadEnv();

const migrationsDir = path.join(REPO_ROOT, 'database', 'migrations');
const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();

if (!files.length) {
  console.error('No migration files found in database/migrations');
  process.exit(1);
}

// Probe: is postgres reachable?
const probe = runSql('SELECT 1');
if (!probe.ok) {
  console.error('Cannot reach postgres via "docker compose exec postgres".');
  console.error('Start the stack first:  docker compose up -d');
  console.error(probe.stderr);
  process.exit(1);
}

let appliedCount = 0;
for (const file of files) {
  const check = runSql(`SELECT 1 FROM schema_migrations WHERE filename = ${sqlLiteral(file)}`);
  if (check.ok && check.stdout === '1') {
    console.log(`  skip    ${file} (already applied)`);
    continue;
  }

  const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
  const bookkeeping = `\nINSERT INTO schema_migrations (filename) VALUES (${sqlLiteral(file)});\n`;
  const result = runSqlScript(sql + bookkeeping);
  if (!result.ok) {
    console.error(`  FAILED  ${file}`);
    console.error(result.stderr);
    process.exit(1);
  }
  console.log(`  applied ${file}`);
  appliedCount += 1;
}

console.log(appliedCount ? `Done — ${appliedCount} migration(s) applied.` : 'Done — schema already up to date.');
