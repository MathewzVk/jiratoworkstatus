'use strict';
// Runs psql inside the postgres docker-compose service.
// Avoids requiring a host-side psql install or the `pg` npm package.

const { spawnSync } = require('child_process');
const { REPO_ROOT } = require('./env');

function psqlArgs(sql, db) {
  return [
    'compose', 'exec', '-T', 'postgres',
    'psql', '-U', process.env.POSTGRES_USER || 'jwa',
    '-d', db || process.env.APP_DB_NAME || 'timesheet',
    '-v', 'ON_ERROR_STOP=1',
    '-t', '-A',
  ].concat(sql === null ? [] : ['-c', sql]);
}

/**
 * Run a SQL command string (-c). Returns { ok, stdout, stderr }.
 */
function runSql(sql, db) {
  const result = spawnSync('docker', psqlArgs(sql, db), {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
  });
  return {
    ok: result.status === 0,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
  };
}

/**
 * Pipe SQL (possibly multi-statement) through psql stdin in a single transaction.
 */
function runSqlScript(sqlText, db) {
  const args = [
    'compose', 'exec', '-T', 'postgres',
    'psql', '-U', process.env.POSTGRES_USER || 'jwa',
    '-d', db || process.env.APP_DB_NAME || 'timesheet',
    '-v', 'ON_ERROR_STOP=1',
    '--single-transaction',
  ];
  const result = spawnSync('docker', args, {
    cwd: REPO_ROOT,
    input: sqlText,
    encoding: 'utf8',
    shell: false,
  });
  return {
    ok: result.status === 0,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
  };
}

/** Escape a JS string as a SQL single-quoted literal. null -> NULL */
function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replace(/'/g, "''")}'`;
}

module.exports = { runSql, runSqlScript, sqlLiteral };
