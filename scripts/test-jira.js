'use strict';
/**
 * Jira Cloud connectivity check (Phase 1 exit criterion: "test Jira call succeeds").
 *
 * Verifies, in order:
 *   1. GET /rest/api/3/myself            — authentication, account identity
 *   2. GET /rest/api/3/search/jql        — the enhanced JQL search endpoint with
 *      the exact JQL shape from Section 6.2 (bounded query, nextPageToken
 *      pagination contract)
 *   3. GET /rest/api/3/worklog/updated   — late-worklog sweep endpoint exists
 *
 * Usage:  node scripts/test-jira.js [YYYY-MM-DD]
 */
const { loadEnv, requireEnv } = require('./lib/env');

loadEnv();
requireEnv('JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN');

const baseUrl = process.env.JIRA_BASE_URL.replace(/\/+$/, '');
const testDate = process.argv[2] || process.env.JIRA_TEST_DATE || new Date().toISOString().slice(0, 10);
const auth = Buffer.from(`${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`).toString('base64');

async function jiraGet(path) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: {
      Authorization: `Basic ${auth}`,
      Accept: 'application/json',
    },
  });
  if (res.status === 429) {
    const retryAfter = res.headers.get('retry-after');
    throw new Error(`Rate limited (429), Retry-After: ${retryAfter}`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${res.statusText} — ${body.slice(0, 300)}`);
  }
  return res.json();
}

async function main() {
  console.log(`Jira site:  ${baseUrl}`);
  console.log(`Test date:  ${testDate}\n`);

  // 1. Identity
  let myself;
  try {
    myself = await jiraGet('/rest/api/3/myself');
  } catch (err) {
    if (String(err.message).includes('401')) {
      console.error('FAIL  /myself returned 401 — check JIRA_EMAIL and JIRA_API_TOKEN.');
    } else if (String(err.message).includes('403')) {
      console.error('FAIL  /myself returned 403 — token valid but no permission.');
    } else {
      console.error(`FAIL  /myself — ${err.message}`);
    }
    process.exit(1);
  }
  console.log(`PASS  /myself — logged in as "${myself.displayName}" (accountId: ${myself.accountId})`);
  console.log('      Hint: store this accountId in app_user.jira_account_id (see documentation/setup.md).');

  // 2. Enhanced JQL search with the Section 6.2 query shape.
  const jql = `worklogAuthor = currentUser() AND worklogDate = "${testDate}"`;
  const params = new URLSearchParams({
    jql,
    maxResults: '5',
    fields: 'summary,project,issuetype,status',
  });
  try {
    const result = await jiraGet(`/rest/api/3/search/jql?${params}`);
    const keys = (result.issues || []).map((i) => i.key);
    console.log(`PASS  /rest/api/3/search/jql — ${keys.length} issue(s) with your worklogs on ${testDate}: ${keys.join(', ') || '(none)'}`);
    console.log(`      pagination contract: isLast=${result.isLast} nextPageToken ${result.nextPageToken ? 'present' : 'absent (last page)'}`);
  } catch (err) {
    console.error(`FAIL  /rest/api/3/search/jql — ${err.message}`);
    console.error('      The legacy /rest/api/3/search is removed on Cloud; this endpoint must work.');
    process.exit(1);
  }

  // 3. Late-worklog sweep endpoint (Section 6.2).
  try {
    const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const updated = await jiraGet(`/rest/api/3/worklog/updated?since=${since}`);
    const count = (updated.values || []).length;
    console.log(`PASS  /rest/api/3/worklog/updated — ${count} worklog update(s) in the last 7 days`);
  } catch (err) {
    console.error(`FAIL  /rest/api/3/worklog/updated — ${err.message}`);
    process.exit(1);
  }

  console.log('\nJira integration prerequisites look good.');
}

main().catch((err) => {
  console.error(`Unexpected failure: ${err.message}`);
  process.exit(1);
});
