'use strict';
/**
 * Phase 2 verification tool: print the user's own Jira worklogs for one IST
 * calendar date as a table, exactly as retrieved before any timeline logic.
 *
 *   node scripts/fetch-day.js YYYY-MM-DD [--record]
 *
 * --record also upserts the rows into jira_worklog_processed
 * (idempotent — re-recording the same day changes nothing semantically).
 *
 * Read-only against Jira. No rounding, no placement, no invention of time.
 */
const { loadEnv, requireEnv } = require('./lib/env');
const { createClient } = require('./lib/jira-client');
const { runSql, runSqlScript, sqlLiteral } = require('./lib/pg');

loadEnv();

const dateArg = process.argv.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
const record = process.argv.includes('--record');

if (!dateArg) {
  console.error('Usage: node scripts/fetch-day.js YYYY-MM-DD [--record]');
  process.exit(1);
}

/** Author filter: JIRA_ACCOUNT_ID env, else the seeded app_user row. */
function resolveAccountId() {
  if (process.env.JIRA_ACCOUNT_ID) return process.env.JIRA_ACCOUNT_ID;
  const row = runSql('SELECT jira_account_id FROM app_user ORDER BY id LIMIT 1');
  if (row.ok && row.stdout) return row.stdout;
  return null;
}

function fmtDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

async function main() {
  requireEnv('JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN');
  const accountId = resolveAccountId();
  if (!accountId) {
    console.error('No Jira accountId available. Run scripts/test-jira.js and store the');
    console.error('printed accountId in app_user.jira_account_id (see documentation/setup.md),');
    console.error('or set JIRA_ACCOUNT_ID in .env.');
    process.exit(1);
  }
  const client = createClient({
    baseUrl: process.env.JIRA_BASE_URL,
    email: process.env.JIRA_EMAIL,
    apiToken: process.env.JIRA_API_TOKEN,
    accountId,
  });

  const rows = await client.getMyWorklogsForDate(dateArg);

  console.log(`\nWorklogs for ${dateArg} (Asia/Kolkata), author-filtered to your accountId\n`);
  if (!rows.length) {
    console.log('  (no worklogs found for you on this date)');
  } else {
    const rowsByIssue = new Map();
    for (const row of rows) {
      if (!rowsByIssue.has(row.issueKey)) rowsByIssue.set(row.issueKey, []);
      rowsByIssue.get(row.issueKey).push(row);
    }

    console.log('  Started IST | Issue   | Project | Duration | Comment');
    console.log('  ------------+---------+---------+----------+---------------------------------');
    let daySeconds = 0;
    for (const [issueKey, issueRows] of rowsByIssue) {
      let issueSeconds = 0;
      for (const row of issueRows) {
        issueSeconds += row.timeSpentSeconds;
        const comment = (row.commentText || '').replace(/\s+/g, ' ').slice(0, 33);
        console.log(
          `  ${row.startedIstTime.padEnd(11)} | ${row.issueKey.padEnd(7)} | ${row.projectKey.padEnd(7)} | ${fmtDuration(row.timeSpentSeconds).padEnd(8)} | ${comment}`,
        );
      }
      daySeconds += issueSeconds;
      const summary = issueRows[0].summary.slice(0, 40);
      console.log(`  ${''.padEnd(11)} | ${issueKey.padEnd(7)} | subtotal  | ${fmtDuration(issueSeconds).padEnd(8)} | ${summary}`);
    }
    console.log('  ------------+---------+---------+----------+---------------------------------');
    const totalMinutes = Math.round(daySeconds / 60);
    console.log(`  TOTAL: ${fmtDuration(daySeconds)} (${totalMinutes} minutes, ${rows.length} worklog(s), ${rowsByIssue.size} issue(s))`);
  }

  if (record && rows.length) {
    const userId = '1'; // single-user scope; seed creates the first app_user
    const values = rows.map((r) => `  (${sqlLiteral(r.worklogId)}, ${userId}, ${sqlLiteral(r.issueKey)}, ${sqlLiteral(dateArg)}, ${r.timeSpentSeconds}, ${sqlLiteral(r.updatedIso)})`).join(',\n');
    const sql = `INSERT INTO jira_worklog_processed
  (jira_worklog_id, user_id, jira_issue_key, work_date, time_spent_seconds, jira_updated_at)
VALUES
${values}
ON CONFLICT (jira_worklog_id) DO UPDATE SET
  jira_issue_key = EXCLUDED.jira_issue_key,
  work_date = EXCLUDED.work_date,
  time_spent_seconds = EXCLUDED.time_spent_seconds,
  jira_updated_at = EXCLUDED.jira_updated_at;
`;
    const result = runSqlScript(sql);
    if (!result.ok) {
      console.error('\n--record failed:');
      console.error(result.stderr);
      process.exit(1);
    }
    console.log(`\nrecorded ${rows.length} worklog(s) in jira_worklog_processed (idempotent upsert)`);
  }
}

main().catch((err) => {
  console.error(`fetch-day failed: ${err.message}`);
  process.exit(1);
});
