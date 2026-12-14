'use strict';
/**
 * Timezone assignment tests — Section 6.3: every worklog started timestamp
 * is converted to Asia/Kolkata before assigning it to a work date.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseJiraTimestamp, istDateString, istTimeString, istEpochMs } = require('../scripts/lib/ist-time');

test('worklog at 23:59:59 IST stays on the same IST date', () => {
  // 2026-12-11 23:59:59 IST == 18:29:59 UTC
  assert.equal(istDateString('2026-12-11T18:29:59.000+0000'), '2026-12-11');
});

test('worklog at exactly midnight IST rolls to the next IST date', () => {
  // 2026-12-12 00:00:00 IST == 2026-12-11 18:30:00 UTC — same UTC day, next IST day
  assert.equal(istDateString('2026-12-11T18:30:00.000+0000'), '2026-12-12');
});

test('worklog minutes after midnight IST belongs to the new date', () => {
  // 2026-12-12 00:15 IST — late-evening UTC work must not leak backwards
  assert.equal(istDateString('2026-12-11T18:45:00.000+0000'), '2026-12-12');
});

test('timestamp already carrying an IST offset parses correctly', () => {
  assert.equal(istDateString('2026-12-11T23:45:00.000+0530'), '2026-12-11');
  assert.equal(istDateString('2026-12-12T00:15:00.000+0530'), '2026-12-12');
});

test('morning worklog UTC vs IST same-day behaviour', () => {
  // 2026-12-11 10:00 IST == 04:30 UTC — trivial case, guards regressions
  assert.equal(istDateString('2026-12-11T04:30:00.000+0000'), '2026-12-11');
});

test('Jira colon-less offset format is normalized and parsed', () => {
  const d = parseJiraTimestamp('2021-01-17T12:34:00.000+0000');
  assert.equal(d.toISOString(), '2021-01-17T12:34:00.000Z');
  const d2 = parseJiraTimestamp('2021-01-17T12:34:00.000+0530');
  assert.equal(d2.toISOString(), '2021-01-17T07:04:00.000Z');
});

test('istTimeString renders 24-hour IST wall clock', () => {
  assert.equal(istTimeString('2026-12-11T09:15:00.000+0000'), '14:45');
  assert.equal(istTimeString('2026-12-11T18:30:00.000+0000'), '00:00');
});

test('istEpochMs computes the exact instant of an IST wall-clock time', () => {
  // 14:30 IST == 09:00 UTC
  assert.equal(new Date(istEpochMs('2026-12-11', 14, 30)).toISOString(), '2026-12-11T09:00:00.000Z');
  // midnight IST == 18:30 UTC previous day
  assert.equal(new Date(istEpochMs('2026-12-12', 0, 0)).toISOString(), '2026-12-11T18:30:00.000Z');
});

test('unparseable timestamps throw rather than silently misassign', () => {
  assert.throws(() => parseJiraTimestamp('not-a-date'), /Unparseable/);
});
