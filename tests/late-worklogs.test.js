'use strict';
/**
 * Late-worklog sweep tests (Section 6.3). The updated/deleted endpoints are
 * site-wide — author filtering after hydration is mandatory.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyUpdatedWorklogs, classifyDeletedWorklogs, groupByWorkDate } = require('../scripts/lib/late-worklogs');

const ME = 'user-me-123';
const OTHER = 'user-other-999';

function hydrated(id, accountId, started, seconds, updated = '2026-12-12T10:00:00.000+0000') {
  return {
    id: String(id),
    issueId: '10001',
    author: { accountId },
    started,
    timeSpentSeconds: seconds,
    updated,
  };
}

test('site-wide sweep: other users worklogs are filtered out', () => {
  const rows = classifyUpdatedWorklogs([
    hydrated(1, ME, '2026-12-11T05:00:00.000+0000', 3600),
    hydrated(2, OTHER, '2026-12-11T05:00:00.000+0000', 3600),
  ], { userAccountId: ME, processed: new Map() });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].worklogId, '1');
  assert.equal(rows[0].changeType, 'NEW');
});

test('NEW vs unchanged vs CHANGED classification', () => {
  const processed = new Map([
    ['2', { timeSpentSeconds: 3600, updatedMs: Date.parse('2026-12-12T10:00:00Z'), workDate: '2026-12-11' }],
    ['3', { timeSpentSeconds: 3600, updatedMs: Date.parse('2026-12-12T10:00:00Z'), workDate: '2026-12-11' }],
  ]);
  const rows = classifyUpdatedWorklogs([
    hydrated(1, ME, '2026-12-11T05:00:00.000+0000', 3600), // never processed -> NEW
    hydrated(2, ME, '2026-12-11T05:00:00.000+0000', 3600), // identical -> ignored
    hydrated(3, ME, '2026-12-11T05:00:00.000+0000', 5400), // duration changed -> CHANGED
  ], { userAccountId: ME, processed });
  assert.deepEqual(rows.map((r) => [r.worklogId, r.changeType]), [['1', 'NEW'], ['3', 'CHANGED']]);
});

test('changed update timestamp alone counts as CHANGED', () => {
  const processed = new Map([
    ['2', { timeSpentSeconds: 3600, updatedMs: Date.parse('2026-12-11T10:00:00Z'), workDate: '2026-12-11' }],
  ]);
  const rows = classifyUpdatedWorklogs([
    hydrated(2, ME, '2026-12-11T05:00:00.000+0000', 3600, '2026-12-12T10:00:00.000+0000'),
  ], { userAccountId: ME, processed });
  assert.deepEqual(rows.map((r) => r.changeType), ['CHANGED']);
});

test('lookback window filtering uses IST work dates', () => {
  const rows = classifyUpdatedWorklogs([
    hydrated(1, ME, '2026-12-11T18:45:00.000+0000', 3600), // IST date 2026-12-12
    hydrated(2, ME, '2026-11-01T05:00:00.000+0000', 3600), // way outside window
  ], {
    userAccountId: ME,
    processed: new Map(),
    lookbackFrom: '2026-12-05',
    lookbackTo: '2026-12-11',
  });
  assert.equal(rows.length, 0, '12th is outside a window ending on the 11th — IST assignment decides');
  const rowsWide = classifyUpdatedWorklogs([
    hydrated(1, ME, '2026-12-11T18:45:00.000+0000', 3600),
  ], {
    userAccountId: ME,
    processed: new Map(),
    lookbackFrom: '2026-12-05',
    lookbackTo: '2026-12-12',
  });
  assert.equal(rowsWide.length, 1);
  assert.equal(rowsWide[0].workDate, '2026-12-12');
});

test('deletions only matter when the worklog was previously processed', () => {
  const processed = new Map([
    ['10', { timeSpentSeconds: 3600, updatedMs: 0, workDate: '2026-12-10' }],
  ]);
  const rows = classifyDeletedWorklogs([
    { worklogId: 10, updatedTime: 5000 },
    { worklogId: 99, updatedTime: 5001 }, // never processed -> irrelevant
  ], processed);
  assert.deepEqual(rows, [{ worklogId: '10', workDate: '2026-12-10', updatedMs: 5000, changeType: 'DELETED' }]);
});

test('groupByWorkDate buckets rows for the entered/not-entered decision', () => {
  const grouped = groupByWorkDate([
    { worklogId: '1', workDate: '2026-12-10', changeType: 'NEW' },
    { worklogId: '2', workDate: '2026-12-10', changeType: 'CHANGED' },
    { worklogId: '3', workDate: '2026-12-11', changeType: 'NEW' },
    { worklogId: '4', workDate: null, changeType: 'DELETED' },
  ]);
  assert.equal(grouped.get('2026-12-10').length, 2);
  assert.equal(grouped.get('2026-12-11').length, 1);
  assert.equal(grouped.size, 2, 'rows without a work date are not bucketed');
});
