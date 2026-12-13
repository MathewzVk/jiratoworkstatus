'use strict';
/**
 * Imports holiday/leave/half-day rows into working_calendar from a CSV file
 * (open item #11 — CSV import chosen as the calendar source).
 *
 * CSV format (see config/calendar.example.csv):
 *   calendar_date,day_type,expected_minutes,note
 *   2026-12-25,HOLIDAY,,Christmas
 *   2027-01-02,LEAVE,,Personal leave
 *   2027-02-10,HALF_DAY,240,Team offsite afternoon
 *
 * - calendar_date: YYYY-MM-DD (required)
 * - day_type: HOLIDAY | LEAVE | HALF_DAY | WORKING (required)
 * - expected_minutes: integer, optional (meaningful for HALF_DAY; empty for
 *   HOLIDAY/LEAVE)
 * - note: free text, optional; may be empty. No commas inside the note
 *   unless the field is double-quoted.
 * - lines starting with # are comments.
 *
 * Rows are upserted on (user_id, calendar_date), so re-importing a corrected
 * file is safe. Usage: node scripts/import-calendar.js [path-to-csv]
 */
const fs = require('fs');
const path = require('path');
const { loadEnv, REPO_ROOT } = require('./lib/env');
const { runSql, runSqlScript, sqlLiteral } = require('./lib/pg');

loadEnv();

const csvPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(REPO_ROOT, 'config', 'calendar.csv');

if (!fs.existsSync(csvPath)) {
  console.error(`Calendar file not found: ${csvPath}`);
  console.error('Copy config/calendar.example.csv to config/calendar.csv and edit it.');
  process.exit(1);
}

const DAY_TYPES = new Set(['HOLIDAY', 'LEAVE', 'HALF_DAY', 'WORKING']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Small CSV parser handling double-quoted fields. */
function parseCsvLine(line) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
      else if (ch === '"') inQuotes = false;
      else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { fields.push(cur); cur = ''; }
    else cur += ch;
  }
  fields.push(cur);
  return fields.map((f) => f.trim());
}

const lines = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/);
const rows = [];
const errors = [];
let headerSeen = false;

lines.forEach((line, idx) => {
  const trimmed = line.trim();
  const lineNo = idx + 1;
  if (!trimmed || trimmed.startsWith('#')) return;
  if (!headerSeen && trimmed.toLowerCase().startsWith('calendar_date')) {
    headerSeen = true;
    return;
  }
  const [date, dayType, expectedMinutes, note] = parseCsvLine(trimmed);
  if (!DATE_RE.test(date || '')) {
    errors.push(`line ${lineNo}: bad calendar_date '${date}'`);
    return;
  }
  if (!DAY_TYPES.has((dayType || '').toUpperCase())) {
    errors.push(`line ${lineNo}: bad day_type '${dayType}'`);
    return;
  }
  let minutes = null;
  if (expectedMinutes) {
    minutes = Number.parseInt(expectedMinutes, 10);
    if (!Number.isInteger(minutes) || minutes <= 0) {
      errors.push(`line ${lineNo}: bad expected_minutes '${expectedMinutes}'`);
      return;
    }
  }
  rows.push({ date, dayType: dayType.toUpperCase(), minutes, note: note || null });
});

if (errors.length) {
  console.error('CSV validation errors — nothing imported:');
  errors.forEach((e) => console.error(`  ${e}`));
  process.exit(1);
}

if (!rows.length) {
  console.log('No data rows found in the CSV — nothing to import.');
  process.exit(0);
}

const userRow = runSql('SELECT id FROM app_user ORDER BY id LIMIT 1');
if (!userRow.ok || !userRow.stdout) {
  console.error('No app_user found. Run:  node scripts/seed.js');
  process.exit(1);
}
const userId = userRow.stdout;

const values = rows.map((r) => `  (${userId}, ${sqlLiteral(r.date)}, ${sqlLiteral(r.dayType)}, ${r.minutes === null ? 'NULL' : r.minutes}, ${sqlLiteral(r.note)})`).join(',\n');
const sql = `INSERT INTO working_calendar (user_id, calendar_date, day_type, expected_minutes, note) VALUES
${values}
ON CONFLICT (user_id, calendar_date) DO UPDATE SET
  day_type = EXCLUDED.day_type,
  expected_minutes = EXCLUDED.expected_minutes,
  note = EXCLUDED.note;
`;

const result = runSqlScript(sql);
if (!result.ok) {
  console.error('Import failed:');
  console.error(result.stderr);
  process.exit(1);
}
console.log(`Imported ${rows.length} calendar row(s) from ${path.basename(csvPath)}.`);
