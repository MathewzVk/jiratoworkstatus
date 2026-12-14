'use strict';
/**
 * Lists distinct Jira project keys across issues the user TOUCHED in the
 * last N days (default 30): as assignee, reporter, or commenter.
 * Input data for the mapping table (open item #3) — complements
 * scripts/list-projects.js, which is worklog-based.
 *
 *   node scripts/list-touched-projects.js [--days 30]
 *
 * JQL note: native Jira Cloud JQL cannot search by comment author
 * (`commentedBy` is a ScriptRunner app extension). Candidate issues come
 * from native JQL (assignee/reporter/watcher — commenting auto-adds a
 * watcher in default Jira), and actual commenting is confirmed by scanning
 * comment authors client-side. Read-only.
 */
const { loadEnv, requireEnv } = require('./lib/env');
const { createClient } = require('./lib/jira-client');
const { istDateString } = require('./lib/ist-time');
const { runSql } = require('./lib/pg');

loadEnv();

function argValue(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

async function main() {
  requireEnv('JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN');

  const days = Number.parseInt(argValue('--days', '30'), 10);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    console.error('Usage: node scripts/list-touched-projects.js [--days 1..365]');
    process.exit(1);
  }

  let accountId = process.env.JIRA_ACCOUNT_ID;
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

  const jql = `(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND updated >= -${days}d`;
  console.error(`Searching: ${jql}`);
  const issues = await client.searchJql(jql, ['summary', 'project', 'assignee', 'reporter']);
  console.error(`${issues.length} candidate issue(s); scanning comments where needed…`);

  const windowStartMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const byProject = new Map();

  function projectRow(issue) {
    const project = (issue.fields && issue.fields.project) || {};
    const key = project.key || '(no project)';
    if (!byProject.has(key)) {
      byProject.set(key, {
        projectKey: key,
        projectName: project.name || '',
        issues: new Set(),
        asAssignee: new Set(),
        asReporter: new Set(),
        asCommenter: new Set(),
      });
    }
    return byProject.get(key);
  }

  for (const issue of issues) {
    const fields = issue.fields || {};
    const agg = projectRow(issue);
    agg.issues.add(issue.key);
    if (fields.assignee && fields.assignee.accountId === accountId) agg.asAssignee.add(issue.key);
    if (fields.reporter && fields.reporter.accountId === accountId) agg.asReporter.add(issue.key);

    // Confirm actual commenting: watcher membership alone is only a proxy.
    if (!agg.asCommenter.has(issue.key)) {
      const comments = await client.getIssueComments(issue.key);
      const mine = comments.some((c) => {
        if (!c.author || c.author.accountId !== accountId) return false;
        const createdMs = Date.parse((c.created || '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
        return createdMs >= windowStartMs;
      });
      if (mine) agg.asCommenter.add(issue.key);
    }
  }

  const rows = [...byProject.values()].sort((a, b) => b.issues.size - a.issues.size);
  console.log(`\nProjects you touched in the last ${days} days (assignee / reporter / commenter):\n`);
  if (!rows.length) {
    console.log('  (no touched issues found in the window)');
    return;
  }
  console.log('  Project key | Project name                 | Issues | Assignee | Reporter | Commenter');
  console.log('  ------------+------------------------------+--------+----------+----------+----------');
  for (const row of rows) {
    console.log(
      `  ${row.projectKey.padEnd(11)} | ${row.projectName.slice(0, 28).padEnd(28)} | ${String(row.issues.size).padEnd(6)} | ${String(row.asAssignee.size).padEnd(8)} | ${String(row.asReporter.size).padEnd(8)} | ${String(row.asCommenter.size).padEnd(8)}`,
    );
  }
  console.log('\nUse these keys to fill jira_workstatus_mapping — see documentation/mapping.md');
  console.error(`(today in IST: ${istDateString(new Date())}; scanned ${issues.length} issue(s))`);
}

main().catch((err) => {
  console.error(`list-touched-projects failed: ${err.message}`);
  process.exit(1);
});
