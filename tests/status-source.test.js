'use strict';
/**
 * Status-mode retrieval tests — fully mocked. Covers WAS-JQL construction,
 * changelog reconstruction, exact IST re-verification, comment filtering,
 * the R1 parent-exclusion rule, evidence flags and ordering.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildStatusJql, buildCommentCandidateJql, fieldTimeline, valuesHeldDuring,
  daysInStatusOnDate, compareIssueKeys, firstCommentLineOnDate,
  getCandidatesForDate, resolveTimeSourceMode, isIstProfile,
} = require('../scripts/lib/status-source');
const { istEpochMs } = require('../scripts/lib/ist-time');

const ME = 'user-me-123';

const RULES = [
  { issueType: 'Story', statusName: 'In Progress', projectKey: null },
  { issueType: 'Sub-task', statusName: 'In Progress', projectKey: null },
  { issueType: 'Task', statusName: 'Define', projectKey: null },
  { issueType: 'Bug', statusName: 'Assigned', projectKey: null },
];

test('buildStatusJql: one clause per rule wrapped in ORs, assignee WAS present', () => {
  const jql = buildStatusJql(RULES, '2026-12-14');
  assert.ok(jql.includes('assignee WAS currentUser() ON "2026-12-14"'));
  assert.ok(jql.includes('(issuetype = "Story" AND status WAS "In Progress" ON "2026-12-14")'));
  assert.ok(jql.includes('(issuetype = "Task" AND status WAS "Define" ON "2026-12-14")'));
  assert.ok((jql.match(/ OR /g) || []).length === 3, 'four rules joined by three ORs');
});

test('buildStatusJql: project-scoped rule narrows its clause only', () => {
  const jql = buildStatusJql([{ issueType: 'Task', statusName: 'Define', projectKey: 'SPIC' }], '2026-12-14');
  assert.ok(jql.includes('project = "SPIC"'));
});

test('buildCommentCandidateJql widens by one day each side', () => {
  const jql = buildCommentCandidateJql('2026-12-14');
  assert.ok(jql.includes('watcher = currentUser()'));
  assert.ok(jql.includes('updated >= "2026-12-13"'));
  assert.ok(jql.includes('updated <= "2026-12-15"'));
});

function cl(ms, items) {
  return { created: new Date(ms).toISOString(), items };
}
function statusItem(from, to) {
  return { field: 'status', from, to, fromString: from, toString: to };
}

test('fieldTimeline reconstructs intervals from creation through transitions', () => {
  const created = Date.parse('2026-12-01T04:00:00Z');
  const entries = [
    cl(Date.parse('2026-12-09T16:12:00Z'), [statusItem('New', 'Define')]),
  ];
  const intervals = fieldTimeline(entries, 'status', created, 'Define');
  assert.deepEqual(
    intervals.map((iv) => [iv.value, iv.fromMs, iv.toMs]),
    [
      ['New', created, Date.parse('2026-12-09T16:12:00Z')],
      ['Define', Date.parse('2026-12-09T16:12:00Z'), null],
    ],
  );
});

test('valuesHeldDuring implements any-overlap semantics', () => {
  const created = Date.parse('2026-12-01T04:00:00Z');
  const intervals = fieldTimeline(
    [cl(Date.parse('2026-12-09T16:12:00Z'), [statusItem('New', 'Define')])],
    'status', created, 'Define',
  );
  const day9Start = istEpochMs('2026-12-09', 0, 0);
  const day9End = istEpochMs('2026-12-10', 0, 0);
  const held9 = valuesHeldDuring(intervals, day9Start, day9End);
  assert.ok(held9.has('New') && held9.has('Define'), 'transition day holds both — the WAS discriminator');
  const held8 = valuesHeldDuring(intervals, istEpochMs('2026-12-08', 0, 0), day9Start);
  assert.ok(held8.has('New') && !held8.has('Define'));
});

test('daysInStatusOnDate counts inclusive IST calendar days', () => {
  const created = Date.parse('2026-12-01T04:00:00Z');
  const intervals = fieldTimeline(
    [cl(Date.parse('2026-12-09T16:12:00Z'), [statusItem('New', 'Define')])],
    'status', created, 'Define',
  );
  const n = daysInStatusOnDate(intervals, 'Define', istEpochMs('2026-12-14', 0, 0), istEpochMs('2026-12-15', 0, 0), '2026-12-14');
  // entered Define on 2026-12-09 IST (16:12 UTC = 21:42 IST) -> 9,10,11,12,13,14 = 6 days
  assert.equal(n, 6);
  assert.equal(daysInStatusOnDate(intervals, 'New', istEpochMs('2026-12-14', 0, 0), istEpochMs('2026-12-15', 0, 0), '2026-12-14'), null);
});

test('compareIssueKeys orders by project then numeric issue number', () => {
  const keys = ['SPIC-100', 'MED-9', 'SPIC-99', 'MED-100', 'SPIC-9'];
  keys.sort(compareIssueKeys);
  assert.deepEqual(keys, ['MED-9', 'MED-100', 'SPIC-9', 'SPIC-99', 'SPIC-100']);
});

function adfComment(accountId, created, text) {
  return {
    author: { accountId },
    created,
    body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
  };
}

test('firstCommentLineOnDate: author filter + IST date + first line only', () => {
  const comments = [
    adfComment(ME, '2026-12-14T03:30:00.000+0000', 'First line here\nsecond line dropped'),   // 09:00 IST
    adfComment(OTHER(), '2026-12-14T04:00:00.000+0000', 'not mine'),
    adfComment(ME, '2026-12-13T18:45:00.000+0000', 'midnight-side: belongs to the 14th IST'), // 00:15 IST 14th!
    adfComment(ME, '2026-12-12T10:00:00.000+0000', 'wrong day'),
  ];
  function OTHER() { return 'user-other-999'; }
  const line = firstCommentLineOnDate(comments, ME, '2026-12-14');
  // earliest of mine on the IST date wins: the 00:15 IST one
  assert.equal(line, 'midnight-side: belongs to the 14th IST');
  assert.equal(firstCommentLineOnDate(comments, ME, '2026-12-13'), null, 'UTC date must not leak');
});

test('resolveTimeSourceMode: STATUS/WORKLOG/HYBRID semantics', () => {
  assert.equal(resolveTimeSourceMode('STATUS', 5), 'STATUS');
  assert.equal(resolveTimeSourceMode('WORKLOG', 0), 'WORKLOG');
  assert.equal(resolveTimeSourceMode('HYBRID', 3), 'WORKLOG');
  assert.equal(resolveTimeSourceMode('HYBRID', 0), 'STATUS');
  assert.throws(() => resolveTimeSourceMode('BOGUS', 0));
});

test('isIstProfile accepts both IANA names and rejects others', () => {
  assert.ok(isIstProfile('Asia/Kolkata'));
  assert.ok(isIstProfile('Asia/Calcutta'));
  assert.ok(!isIstProfile('UTC'));
});

// --- full-candidate assembly -------------------------------------------------

function mockClient({ searchResults, changelogByKey, commentsByKey }) {
  return {
    calls: [],
    async searchJql(jql, fields) {
      this.calls.push(jql);
      return searchResults(jql);
    },
    async getIssueChangelog(key) { return changelogByKey[key] || []; },
    async getIssueComments(key) { return commentsByKey[key] || []; },
  };
}

function issue(key, type, status, opts = {}) {
  return {
    key,
    fields: {
      summary: `${key} summary`,
      project: { key: key.split('-')[0], name: 'P' },
      issuetype: { name: type },
      status: { name: status },
      created: '2026-12-01T04:00:00.000+0000',
      assignee: { accountId: ME, displayName: 'Me' },
      parent: opts.parent ? { key: opts.parent } : undefined,
    },
  };
}

test('getCandidatesForDate: status match + evidence + ordering', async () => {
  const dateStr = '2026-12-14';
  const spic9 = issue('SPIC-9', 'Task', 'Define');
  const spic100 = issue('SPIC-100', 'Bug', 'Assigned');
  const client = mockClient({
    searchResults: (jql) => (jql.includes('status WAS') ? [spic100, spic9] : []),
    changelogByKey: {
      'SPIC-9': [cl(Date.parse('2026-12-09T16:12:00Z'), [statusItem('New', 'Define')])],
      'SPIC-100': [cl(Date.parse('2026-12-13T05:00:00Z'), [statusItem('New', 'Assigned')])],
    },
    commentsByKey: {
      'SPIC-9': [adfComment(ME, '2026-12-14T03:30:00.000+0000', 'worked on the filter fix')],
    },
  });
  const rows = await getCandidatesForDate(client, dateStr, { rules: RULES, accountId: ME, displayName: 'Me' });
  assert.deepEqual(rows.map((r) => r.issueKey), ['SPIC-9', 'SPIC-100'], 'numeric ordering within project');
  const r9 = rows[0];
  assert.equal(r9.matchedRule.statusName, 'Define');
  assert.equal(r9.daysInStatus, 6);
  assert.equal(r9.evidence.commentedToday, true);
  assert.equal(r9.commentFirstLine, 'worked on the filter fix');
  assert.equal(r9.evidence.activityToday, true);
  const r100 = rows[1];
  assert.equal(r100.evidence.commentedToday, false);
  assert.equal(r100.evidence.updatedToday, false, 'last transition was the 13th');
});

test('getCandidatesForDate: timezone false positive dropped by exact IST re-verification', async () => {
  const dateStr = '2026-12-14';
  // server returned it as a WAS match, but in exact IST the issue entered
  // Define only on the 15th (e.g. transition 00:30 IST on the 15th)
  const spic5 = issue('SPIC-5', 'Task', 'Define');
  const client = mockClient({
    searchResults: (jql) => (jql.includes('status WAS') ? [spic5] : []),
    changelogByKey: {
      'SPIC-5': [cl(istEpochMs('2026-12-15', 0, 30), [statusItem('New', 'Define')])],
    },
    commentsByKey: {},
  });
  const rows = await getCandidatesForDate(client, dateStr, { rules: RULES, accountId: ME, displayName: 'Me' });
  assert.equal(rows.length, 0);
});

test('getCandidatesForDate: comment-only issue included only when commented that day', async () => {
  const dateStr = '2026-12-14';
  const spic7 = issue('SPIC-7', 'Story', 'To-Do'); // not a matching status
  const client = mockClient({
    searchResults: (jql) => (jql.includes('status WAS') ? [] : [spic7]),
    changelogByKey: {},
    commentsByKey: { 'SPIC-7': [adfComment(ME, '2026-12-14T06:00:00.000+0000', 'investigation notes')] },
  });
  const rows = await getCandidatesForDate(client, dateStr, { rules: RULES, accountId: ME, displayName: 'Me' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].matchedRule, null, 'comment-evidence only');
  assert.equal(rows[0].evidence.commentedToday, true);

  const client2 = mockClient({
    searchResults: (jql) => (jql.includes('status WAS') ? [] : [spic7]),
    changelogByKey: {},
    commentsByKey: { 'SPIC-7': [adfComment(ME, '2026-12-13T06:00:00.000+0000', 'yesterday only')] },
  });
  const rows2 = await getCandidatesForDate(client2, dateStr, { rules: RULES, accountId: ME, displayName: 'Me' });
  assert.equal(rows2.length, 0, 'comment on another day does not count');
});

test('R1: matching Sub-task excludes its parent issue and records evidence', async () => {
  const dateStr = '2026-12-14';
  const parent = issue('SPIC-50', 'Story', 'In Progress');
  const child = issue('SPIC-51', 'Sub-task', 'In Progress', { parent: 'SPIC-50' });
  const mk = () => cl(Date.parse('2026-12-10T05:00:00Z'), [statusItem('To-Do', 'In Progress')]);
  const client = mockClient({
    searchResults: (jql) => (jql.includes('status WAS') ? [parent, child] : []),
    changelogByKey: { 'SPIC-50': [mk()], 'SPIC-51': [mk()] },
    commentsByKey: {},
  });
  const rows = await getCandidatesForDate(client, dateStr, { rules: RULES, accountId: ME, displayName: 'Me' });
  assert.deepEqual(rows.map((r) => r.issueKey), ['SPIC-51'], 'parent SPIC-50 excluded');
  assert.equal(rows[0].evidence.excludedParentKey, 'SPIC-50');
});

test('no-activity flag: status match with no transitions/comments/updates today', async () => {
  const dateStr = '2026-12-14';
  const spic9 = issue('SPIC-9', 'Task', 'Define');
  const client = mockClient({
    searchResults: (jql) => (jql.includes('status WAS') ? [spic9] : []),
    changelogByKey: { 'SPIC-9': [cl(Date.parse('2026-12-01T05:00:00Z'), [statusItem('New', 'Define')])] },
    commentsByKey: {},
  });
  const rows = await getCandidatesForDate(client, dateStr, { rules: RULES, accountId: ME, displayName: 'Me' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].evidence.activityToday, false, 'entered Define long ago, nothing today');
  assert.equal(rows[0].daysInStatus, 14);
});
