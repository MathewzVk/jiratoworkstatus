'use strict';
/**
 * Lists the distinct Jira project keys the user logged time on during the
 * last N days (default 30) — input data for the mapping table (open item #3).
 *
 *   node scripts/list-projects.js [--days 30]
 *
 * Read-only. Author-filtered to the user's accountId, dates in Asia/Kolkata.
 */
const { loadEnv, requireEnv } = require('./lib/env');
const { createClient, addDays } = require('./lib/jira-client');
const { istDateString, istEpochMs } = require('./lib/ist-time');
const { runSql } = require('./lib/pg');

loadEnv();

function argValue(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

function fmtMinutes(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

async function main() {
  requireEnv('JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN');

  const days = Number.parseInt(argValue('--days', '30'), 10);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    console.error('Usage: node scripts/list-projects.js [--days 1..365]');
    process.exit(1);
  }

  const envAccountId = process.env.JIRA_ACCOUNT_ID;
  let accountId = envAccountId;
  if (!accountId) {
    const row = runSql('SELECT jira_account_id FROM app_user ORDER BY id LIMIT 1');
    if (row.ok && row.stdout) accountId = row.stdout;
  }
  if (!accountId) {
    console.error('No Jira accountId available — see documentation/setup.md step 6.');
    process.exit(1);
  }

  const client = createClient({
    baseUrl: process.env.JIRA_BASE_URL,
    email: process.env.JIRA_EMAIL,
    apiToken: process.env.JIRA_API_TOKEN,
    accountId,
  });

  const todayIst = istDateString(new Date());
  const from = addDays(todayIst, -(days - 1));
  console.error(`Scanning ${from} .. ${todayIst} (Asia/Kolkata) — one worklog query per issue…`);

  const issues = await client.searchIssuesWithWorklogs(from, todayIst);
  const windowStartMs = istEpochMs(from, 0, 0);
  const windowEndMs = istEpochMs(addDays(todayIst, 1), 0, 0) - 1;

  const byProject = new Map();
  for (const issue of issues) {
    const worklogs = await client.getIssueWorklogs(issue.key, {
      startedAfterMs: windowStartMs,
      startedBeforeMs: windowEndMs,
    });
    for (const worklog of worklogs) {
      if (!client.isMine(worklog)) continue;
      const row = client.toRow(worklog, issue);
      if (row.startedIstDate < from || row.startedIstDate > todayIst) continue;
      if (!byProject.has(row.projectKey)) {
        byProject.set(row.projectKey, {
          projectKey: row.projectKey,
          projectName: row.projectName,
          minutes: 0,
          days: new Set(),
          issues: new Set(),
        });
      }
      const agg = byProject.get(row.projectKey);
      agg.minutes += Math.round(row.timeSpentSeconds / 60);
      agg.days.add(row.startedIstDate);
      agg.issues.add(row.issueKey);
    }
  }

  const rows = [...byProject.values()].sort((a, b) => b.minutes - a.minutes);
  console.log(`\nProjects you logged time on, ${from} .. ${todayIst} (Asia/Kolkata):\n`);
  if (!rows.length) {
    console.log('  (no worklogs found in the window)');
    return;
  }
  console.log('  Project key | Project name                 | Days | Issues | Total time');
  console.log('  ------------+------------------------------+------+--------+-----------');
  for (const row of rows) {
    console.log(
      `  ${row.projectKey.padEnd(11)} | ${row.projectName.slice(0, 28).padEnd(28)} | ${String(row.days.size).padEnd(4)} | ${String(row.issues.size).padEnd(6)} | ${fmtMinutes(row.minutes)}`,
    );
  }
  console.log('\nUse these keys to fill jira_workstatus_mapping — see documentation/mapping.md');
  console.error(`(scanned ${issues.length} issue(s) matched by the worklog JQL)`);
}

main().catch((err) => {
  console.error(`list-projects failed: ${err.message}`);
  process.exit(1);
});
