'use strict';
/**
 * Status-mode verification tool: show the worked-on candidates for one IST
 * date with their evidence, exactly as the STATUS time source sees them.
 *
 *   node scripts/status-day.js [YYYY-MM-DD]
 *
 * Read-only. No durations are proposed here — this is the retrieval-evidence
 * layer only; timeline placement lives in the Phase 3 module.
 */
const { loadEnv, requireEnv } = require('./lib/env');
const { createClient } = require('./lib/jira-client');
const { getCandidatesForDate, isIstProfile } = require('./lib/status-source');
const { istDateString } = require('./lib/ist-time');
const { runSql } = require('./lib/pg');

loadEnv();

async function main() {
  requireEnv('JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN');
  const dateArg = process.argv.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) || istDateString(new Date());

  let accountId = process.env.JIRA_ACCOUNT_ID;
  if (!accountId) {
    const row = runSql('SELECT jira_account_id FROM app_user ORDER BY id LIMIT 1');
    if (row.ok && row.stdout) accountId = row.stdout;
  }
  const client = createClient({
    baseUrl: process.env.JIRA_BASE_URL,
    email: process.env.JIRA_EMAIL,
    apiToken: process.env.JIRA_API_TOKEN,
    accountId,
  });

  // profile timezone check (user direction): warn loudly if not IST.
  const me = await client.request('/rest/api/3/myself');
  const tzOk = isIstProfile(me.timeZone);
  if (!tzOk) {
    console.error(`⚠ WARNING: your Jira profile timezone is "${me.timeZone}", not Asia/Kolkata.`);
    console.error('  JQL date literals evaluate in the profile timezone — results may shift by a day.');
    console.error('  The exact-IST changelog re-verification still applies, but fix the profile.');
  } else {
    console.error(`profile timezone: ${me.timeZone} (effectively IST — OK)`);
  }

  const rulesRows = runSql("SELECT issue_type, status_name, project_key FROM status_rule WHERE user_id = 1 AND is_active ORDER BY id");
  if (!rulesRows.ok || !rulesRows.stdout) {
    console.error('No active status_rule rows — run: node scripts/seed.js');
    process.exit(1);
  }
  const rules = rulesRows.stdout.split('\n').map((line) => {
    const [issueType, statusName, projectKey] = line.split('|');
    return { issueType, statusName, projectKey: projectKey || null };
  });

  const rows = await getCandidatesForDate(client, dateArg, { rules, accountId, displayName: me.displayName });

  console.log(`\nSTATUS-mode candidates for ${dateArg} (Asia/Kolkata) — times are ARRANGED, NOT RECORDED\n`);
  if (!rows.length) {
    console.log('  (no candidates found — would produce a NEEDS_INPUT draft)');
    return;
  }
  console.log('  Issue    | Type     | Rule status | Days | Evidence                          | Suggested description');
  console.log('  ---------+----------+-------------+------+-----------------------------------+-------------------------------');
  for (const r of rows) {
    const ev = [];
    if (r.matchedRule) ev.push(`status: ${r.matchedRule.statusName}`);
    if (r.evidence.commentedToday) ev.push('commented today');
    if (r.evidence.transitionedToday) ev.push('transitioned today');
    if (r.evidence.updatedToday && !r.evidence.transitionedToday && !r.evidence.commentedToday) ev.push('updated today');
    if (!r.evidence.activityToday) ev.push('⚠ NO ACTIVITY TODAY');
    if (r.evidence.excludedParentKey) ev.push(`excludes parent ${r.evidence.excludedParentKey}`);
    const desc = (r.commentFirstLine || r.summary).slice(0, 30);
    console.log(
      `  ${r.issueKey.padEnd(8)} | ${r.issueType.slice(0, 8).padEnd(8)} | ${(r.matchedRule ? r.matchedRule.statusName : '(comment)').padEnd(11)} | ${String(r.daysInStatus ?? '-').padEnd(4)} | ${ev.join(', ').padEnd(33)} | ${desc}`,
    );
  }
  console.log(`\n${rows.length} candidate(s). require_activity_today is OFF — entries flagged "no activity today" stay removable in the preview.`);
}

main().catch((err) => {
  console.error(`status-day failed: ${err.message}`);
  process.exit(1);
});
