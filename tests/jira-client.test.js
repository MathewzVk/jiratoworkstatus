'use strict';
/**
 * Jira client tests — fully mocked fetch, no network.
 * Covers the user-directed cases: author filtering, midnight-IST edges,
 * pagination (both styles), 429/Retry-After, backoff, auth failure.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient, JiraAuthError, JiraApiError, adfDocToText } = require('../scripts/lib/jira-client');

const ME = 'user-me-123';
const OTHER = 'user-other-999';

function mockResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

/** Build a fetch mock from a list of [matcher, response-or-fn] rules. */
function routerFetch(rules, calls) {
  return async (url, init = {}) => {
    calls.push({ url, init });
    for (const [matcher, responder] of rules) {
      if (typeof matcher === 'string' ? url.includes(matcher) : matcher.test(url)) {
        return typeof responder === 'function' ? responder(url, init) : responder;
      }
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

function worklog(id, accountId, started, seconds, extra = {}) {
  return {
    id: String(id),
    issueId: '10001',
    author: accountId ? { accountId, displayName: accountId } : undefined,
    started,
    timeSpentSeconds: seconds,
    updated: '2026-12-11T10:00:00.000+0000',
    ...extra,
  };
}

function issue(key, projectKey) {
  return {
    id: '10001',
    key,
    fields: {
      summary: `${key} summary`,
      project: { key: projectKey, name: `${projectKey} Project` },
      issuetype: { name: 'Story' },
      status: { name: 'In Progress' },
    },
  };
}

function makeClient(fetchImpl, sleeps) {
  return createClient({
    baseUrl: 'https://example.atlassian.net',
    email: 'u@example.com',
    apiToken: 'token',
    accountId: ME,
    fetchImpl,
    sleepImpl: async (ms) => { sleeps.push(ms); },
    backoffMs: [1, 2, 3],
  });
}

// --- author filtering -------------------------------------------------------

test('author filtering: only my worklogs are kept, others on the same issue excluded', async () => {
  const calls = [];
  const fetchImpl = routerFetch([
    ['/rest/api/3/search/jql', mockResponse(200, { issues: [issue('MED-1', 'MED')], isLast: true })],
    ['/worklog?', mockResponse(200, {
      startAt: 0, maxResults: 100, total: 3,
      worklogs: [
        worklog(1, ME, '2026-12-11T05:30:00.000+0000', 3600),     // 11:00 IST — mine
        worklog(2, OTHER, '2026-12-11T06:30:00.000+0000', 3600),  // colleague — excluded
        worklog(3, null, '2026-12-11T07:30:00.000+0000', 1800),   // missing author — excluded
      ],
    })],
  ], calls);
  const rows = await makeClient(fetchImpl, []).getMyWorklogsForDate('2026-12-11');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].worklogId, '1');
  assert.equal(rows[0].authorAccountId, ME);
});

// --- midnight IST edges ------------------------------------------------------

test('midnight IST: UTC-evening worklog belongs to the next IST date', async () => {
  const calls = [];
  const wl = [worklog(1, ME, '2026-12-11T18:45:00.000+0000', 900)]; // 2026-12-12 00:15 IST
  const fetchImpl = routerFetch([
    ['/rest/api/3/search/jql', mockResponse(200, { issues: [issue('MED-1', 'MED')], isLast: true })],
    ['/worklog?', mockResponse(200, { startAt: 0, maxResults: 100, total: 1, worklogs: wl })],
  ], calls);
  const client = makeClient(fetchImpl, []);
  assert.equal((await client.getMyWorklogsForDate('2026-12-11')).length, 0, 'must not leak into the 11th');
  assert.equal((await client.getMyWorklogsForDate('2026-12-12')).length, 1, 'belongs to the 12th');
});

test('server-side window is the exact IST day in epoch ms', async () => {
  const calls = [];
  const fetchImpl = routerFetch([
    ['/rest/api/3/search/jql', mockResponse(200, { issues: [issue('MED-1', 'MED')], isLast: true })],
    ['/worklog?', mockResponse(200, { startAt: 0, maxResults: 100, total: 0, worklogs: [] })],
  ], calls);
  await makeClient(fetchImpl, []).getMyWorklogsForDate('2026-12-11');
  const wlCall = calls.find((c) => c.url.includes('/worklog?'));
  // 2026-12-11 00:00 IST == 2026-12-10T18:30:00Z == 1765758600000; end exclusive next midnight
  assert.ok(wlCall.url.includes(`startedAfter=${Date.parse('2026-12-10T18:30:00Z')}`), wlCall.url);
  assert.ok(wlCall.url.includes(`startedBefore=${Date.parse('2026-12-11T18:30:00Z') - 1}`), wlCall.url);
});

// --- pagination --------------------------------------------------------------

test('search/jql follows nextPageToken until the last page', async () => {
  const calls = [];
  let page = 0;
  const fetchImpl = routerFetch([
    ['/rest/api/3/search/jql', (url) => {
      page += 1;
      if (!url.includes('nextPageToken')) {
        return mockResponse(200, { issues: [issue('MED-1', 'MED')], isLast: false, nextPageToken: 'tok-2' });
      }
      assert.ok(url.includes('nextPageToken=tok-2'));
      return mockResponse(200, { issues: [issue('MED-2', 'MED')], isLast: true });
    }],
  ], calls);
  const client = makeClient(fetchImpl, []);
  const issues = await client.searchIssuesWithWorklogs('2026-12-11', '2026-12-11');
  assert.equal(issues.length, 2);
  assert.equal(page, 2);
});

test('search JQL: single date vs range shapes (Section 6.2)', async () => {
  const calls = [];
  const fetchImpl = routerFetch([
    ['/rest/api/3/search/jql', mockResponse(200, { issues: [], isLast: true })],
  ], calls);
  const client = makeClient(fetchImpl, []);
  const decode = (url) => decodeURIComponent(url.replace(/\+/g, ' '));
  await client.searchIssuesWithWorklogs('2026-12-11', '2026-12-11');
  assert.ok(decode(calls[0].url).includes('worklogAuthor = currentUser() AND worklogDate = "2026-12-11"'), decode(calls[0].url));
  await client.searchIssuesWithWorklogs('2026-11-13', '2026-12-12');
  const rangeJql = decode(calls[1].url);
  assert.ok(rangeJql.includes('worklogDate >= "2026-11-13"') && rangeJql.includes('worklogDate <= "2026-12-12"'));
});

test('issue worklogs paginate startAt until total is reached', async () => {
  const calls = [];
  const fetchImpl = routerFetch([
    [/\/issue\/MED-1\/worklog/, (url) => {
      if (url.includes('startAt=0')) {
        return mockResponse(200, {
          startAt: 0, maxResults: 100, total: 3,
          worklogs: [worklog(1, ME, '2026-12-11T05:30:00.000+0000', 60), worklog(2, ME, '2026-12-11T06:30:00.000+0000', 60)],
        });
      }
      assert.ok(url.includes('startAt=2'), url);
      return mockResponse(200, {
        startAt: 2, maxResults: 100, total: 3,
        worklogs: [worklog(3, ME, '2026-12-11T07:30:00.000+0000', 60)],
      });
    }],
  ], calls);
  const client = makeClient(fetchImpl, []);
  const worklogs = await client.getIssueWorklogs('MED-1');
  assert.equal(worklogs.length, 3);
  assert.deepEqual(worklogs.map((w) => w.id), ['1', '2', '3']);
});

// --- rate limits and errors ---------------------------------------------------

test('429: waits exactly Retry-After then retries', async () => {
  const sleeps = [];
  const calls = [];
  let n = 0;
  const fetchImpl = routerFetch([
    ['/rest/api/3/search/jql', () => {
      n += 1;
      return n === 1
        ? mockResponse(429, {}, { 'retry-after': '2' })
        : mockResponse(200, { issues: [], isLast: true });
    }],
  ], calls);
  const client = makeClient(fetchImpl, sleeps);
  await client.searchIssuesWithWorklogs('2026-12-11', '2026-12-11');
  assert.deepEqual(sleeps, [2000], 'Retry-After: 2 seconds must be honoured');
  assert.equal(n, 2);
});

test('server errors retry with Section 14 backoff then fail', async () => {
  const sleeps = [];
  let n = 0;
  const fetchImpl = routerFetch([
    ['/rest/api/3/search/jql', () => { n += 1; return mockResponse(500, {}); }],
  ], []);
  const client = makeClient(fetchImpl, sleeps);
  await assert.rejects(() => client.searchIssuesWithWorklogs('2026-12-11', '2026-12-11'), JiraApiError);
  assert.deepEqual(sleeps, [1, 2, 3], 'injected backoff sequence 30s/2m/10m in production');
  assert.equal(n, 4); // initial + 3 retries
});

test('authentication failure: no retry at all', async () => {
  const sleeps = [];
  let n = 0;
  const fetchImpl = routerFetch([
    ['/rest/api/3/search/jql', () => { n += 1; return mockResponse(401, {}); }],
  ], []);
  const client = makeClient(fetchImpl, sleeps);
  await assert.rejects(() => client.searchIssuesWithWorklogs('2026-12-11', '2026-12-11'), JiraAuthError);
  assert.equal(n, 1, 'exactly one attempt — Section 14');
  assert.deepEqual(sleeps, []);
});

// --- late-worklog sweep endpoints ----------------------------------------------

test('worklog/updated sweep follows nextPage until lastPage', async () => {
  const calls = [];
  const fetchImpl = routerFetch([
    (matcher => [matcher, (url) => {
      if (url.includes('since=1000') && !url.includes('since=2000')) {
        return mockResponse(200, {
          since: 1000, until: 2000, lastPage: false,
          nextPage: 'https://example.atlassian.net/rest/api/3/worklog/updated?since=2000',
          values: [{ worklogId: 11, updatedTime: 1500 }],
        });
      }
      return mockResponse(200, {
        since: 2000, until: 2500, lastPage: true,
        values: [{ worklogId: 12, updatedTime: 2200 }],
      });
    }])(/\/rest\/api\/3\/worklog\/updated/),
  ], calls);
  const client = makeClient(fetchImpl, []);
  const values = await client.getChangedWorklogIds('updated', 1000);
  assert.deepEqual(values.map((v) => v.worklogId), [11, 12]);
  assert.equal(calls.length, 2, 'followed the absolute nextPage URL once');
});

test('worklog/list chunks ids in groups of 1000', async () => {
  const posts = [];
  const fetchImpl = routerFetch([
    ['/rest/api/3/worklog/list', (url, init) => {
      posts.push(JSON.parse(init.body).ids);
      return mockResponse(200, []);
    }],
  ], []);
  const client = makeClient(fetchImpl, []);
  const ids = Array.from({ length: 1001 }, (_, i) => i + 1);
  await client.getWorklogsByIds(ids);
  assert.equal(posts.length, 2);
  assert.equal(posts[0].length, 1000);
  assert.equal(posts[1].length, 1);
});

// --- ADF extraction --------------------------------------------------------------

test('ADF comments extract to plain text', () => {
  const doc = {
    type: 'doc', version: 1,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Fixed the bug.' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Reviewed ' }, { type: 'text', text: 'MED-9' }] },
    ],
  };
  assert.equal(adfDocToText(doc), 'Fixed the bug.\nReviewed MED-9');
  assert.equal(adfDocToText(null), '');
  assert.equal(adfDocToText('plain string'), 'plain string');
});

// --- ordering input for Section 9.1 ----------------------------------------------

test('rows sort by started instant, ties by issue key then worklog id', async () => {
  const calls = [];
  const fetchImpl = routerFetch([
    ['/rest/api/3/search/jql', mockResponse(200, { issues: [issue('MED-2', 'MED'), issue('MED-1', 'MED')], isLast: true })],
    [/\/issue\/MED-1\/worklog/, mockResponse(200, { startAt: 0, maxResults: 100, total: 1, worklogs: [worklog(5, ME, '2026-12-11T05:00:00.000+0000', 60)] })],
    [/\/issue\/MED-2\/worklog/, mockResponse(200, { startAt: 0, maxResults: 100, total: 1, worklogs: [worklog(9, ME, '2026-12-11T05:00:00.000+0000', 60)] })],
  ], calls);
  const rows = await makeClient(fetchImpl, []).getMyWorklogsForDate('2026-12-11');
  assert.deepEqual(rows.map((r) => r.issueKey), ['MED-1', 'MED-2'], 'same started instant -> issue key order');
});
