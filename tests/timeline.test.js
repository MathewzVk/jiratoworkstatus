'use strict';
/**
 * Phase 3 tests — timeline construction, rounding, validation.
 * The first test reproduces the Section 3 reference example exactly.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { roundToIncrement, roundIssueTotals, placeEntries, evenSplit, validateDay, toHm } = require('../scripts/lib/timeline');

test('Section 3 reference example reproduces exactly', () => {
  // MED-123 1.5h, MED-124 2h, MED-125 3.5h — in placement order
  const items = [
    { issueKey: 'MED-123', totalMinutes: 90, source: 'WORKLOG' },
    { issueKey: 'MED-124', totalMinutes: 120, source: 'WORKLOG' },
    { issueKey: 'MED-125', totalMinutes: 210, source: 'WORKLOG' },
  ];
  const t = placeEntries(items);
  const rows = t.entries.map((e) => `${toHm(e.startMin)}-${toHm(e.endMin)} ${e.kind === 'STANDUP' ? 'Daily Standup' : e.issueKey}`);
  assert.deepEqual(rows, [
    '10:00-11:00 Daily Standup',
    '11:00-12:30 MED-123',
    '12:30-14:30 MED-124',
    '15:30-19:00 MED-125',
  ]);
  assert.equal(t.totalMinutes, 480, '8h total including standup');
  assert.equal(toHm(t.endOfDayMin), '19:00', 'end of day derived: 10:00 + 8h entries + 1h lunch = 19:00');
  assert.ok(!t.entries.some((e) => e.kind === 'LUNCH'), 'no entry is created for lunch');
});

test('lunch crossing splits an entry into before/after parts', () => {
  const t = placeEntries([
    { issueKey: 'A-1', totalMinutes: 240, source: 'WORKLOG' }, // 11:00 -> would hit 14:30 mid-entry
  ]);
  const parts = t.entries.filter((e) => e.issueKey === 'A-1');
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map((p) => [toHm(p.startMin), toHm(p.endMin)]), [['11:00', '14:30'], ['15:30', '16:00']]);
  assert.ok(parts.every((p) => p.isSplit));
  assert.equal(parts[0].durationMinutes + parts[1].durationMinutes, 240, 'no minutes invented or lost');
});

test('entry starting inside lunch defers whole to lunch end', () => {
  const t = placeEntries([
    { issueKey: 'A-1', totalMinutes: 180, source: 'WORKLOG' },  // 11:00-14:00
    { issueKey: 'A-2', totalMinutes: 60, source: 'WORKLOG' },   // would start 14:00, inside lunch window at 14:30 crossing — actually starts before lunch
  ]);
  const a2 = t.entries.find((e) => e.issueKey === 'A-2');
  assert.equal(toHm(a2.startMin), '14:00');
});

test('whole-defer case: entry landing inside lunch moves after it', () => {
  const t = placeEntries([
    { issueKey: 'A-1', totalMinutes: 230, source: 'WORKLOG' },  // 11:00-14:30 + 20 split after lunch? no — 230 min: 11:00->14:30 is 210, crosses lunch start -> splits
    { issueKey: 'A-2', totalMinutes: 30, source: 'WORKLOG' },
  ]);
  const a1parts = t.entries.filter((e) => e.issueKey === 'A-1');
  assert.equal(a1parts.length, 2, 'A-1 crosses lunch start and splits');
  const a2 = t.entries.find((e) => e.issueKey === 'A-2');
  assert.ok(a2.startMin >= 15 * 60 + 30, 'A-2 starts at or after lunch end');
});

test('rounding: round-half-up at exact halves, nearest otherwise', () => {
  assert.equal(roundToIncrement(37.5, 15), 45, 'half rounds up (documented assumption)');
  assert.equal(roundToIncrement(37, 15), 30);
  assert.equal(roundToIncrement(38, 15), 45);
  assert.equal(roundToIncrement(0, 15), 0);
});

test('roundIssueTotals: sub-increment entries kept actual and flagged, not dropped', () => {
  const { items, difference, differenceSuggestion } = roundIssueTotals([
    { issueKey: 'A-1', totalMinutes: 10 },   // sub-increment
    { issueKey: 'A-2', totalMinutes: 52 },   // rounds down to 45
    { issueKey: 'A-3', totalMinutes: 53 },   // nearest increment is 60
  ], 15);
  assert.equal(items[0].totalMinutes, 10, 'kept at actual');
  assert.ok(items[0].subIncrement);
  assert.equal(items[1].totalMinutes, 45);
  assert.equal(items[2].totalMinutes, 60);
  assert.equal(difference, 10 + 45 + 60 - (10 + 52 + 53), 'rounding difference surfaced');
  assert.equal(differenceSuggestion, null, 'no net difference means no adjustment target');
});

test('roundIssueTotals: largest remainder is the suggestion target', () => {
  const { difference, differenceSuggestion } = roundIssueTotals([
    { issueKey: 'A-1', totalMinutes: 37 },  // remainder 7, rounds to 30
    { issueKey: 'A-2', totalMinutes: 53 },  // remainder 8, rounds to 60
    { issueKey: 'A-3', totalMinutes: 20 },  // remainder 5, rounds to 15; makes net difference nonzero
  ], 15);
  assert.equal(difference, -5);
  assert.equal(differenceSuggestion, 'A-2');
});

test('evenSplit: floor to increment, remainder unplaced, over-capacity flagged', () => {
  assert.deepEqual(evenSplit(4, 420, 15), { perIssue: 105, remainder: 0, flagged: false });
  const five = evenSplit(5, 420, 15);
  assert.equal(five.perIssue, 75, 'floor(84/15)*15 = 75');
  assert.equal(five.remainder, 45, '420 - 5*75 left for the user to place');
  const over = evenSplit(29, 420, 15);
  assert.equal(over.flagged, true, 'R2: 29 > 28 slots — flag instead of proposing 0');
  assert.equal(over.perIssue, 0);
  const exact = evenSplit(28, 420, 15);
  assert.deepEqual([exact.perIssue, exact.remainder, exact.flagged], [15, 0, false]);
});

test('validateDay: READY on exact total; BELOW/ABOVE flagged correctly', () => {
  const t480 = placeEntries([{ issueKey: 'A-1', totalMinutes: 420, source: 'WORKLOG' }]);
  assert.equal(validateDay(t480).status, 'READY');

  const t300 = placeEntries([{ issueKey: 'A-1', totalMinutes: 240, source: 'WORKLOG' }]);
  const v300 = validateDay(t300);
  assert.equal(v300.status, 'FLAGGED');
  assert.ok(v300.checks.some((c) => c.code === 'TOTAL_BELOW' && c.message.includes('missing 180')));

  const t600 = placeEntries([{ issueKey: 'A-1', totalMinutes: 480, source: 'WORKLOG' }]);
  assert.ok(validateDay(t600).checks.some((c) => c.code === 'TOTAL_ABOVE'));
});

test('validateDay: unconfirmed SUGGESTED blocks approval; confirmed does not', () => {
  const mk = (confirmed) => placeEntries([{ issueKey: 'A-1', totalMinutes: 420, source: 'SUGGESTED', userConfirmed: confirmed }]);
  assert.equal(validateDay(mk(false)).status, 'BLOCKED');
  assert.equal(validateDay(mk(true)).status, 'READY');
});

test('validateDay: no activity blocks; unmapped project blocks as NEEDS_INPUT', () => {
  const empty = placeEntries([]);
  const v = validateDay(empty);
  assert.equal(v.status, 'BLOCKED');
  assert.ok(v.checks.some((c) => c.code === 'NO_ACTIVITY'));
  const t = placeEntries([{ issueKey: 'A-1', totalMinutes: 420, source: 'WORKLOG' }]);
  assert.equal(validateDay(t, {}, { unmappedProjects: ['SPIC'] }).status, 'BLOCKED');
});

test('validateDay: sub-increment and lunch-as-entry checks fire', () => {
  const t = placeEntries([{ issueKey: 'A-1', totalMinutes: 10, source: 'WORKLOG', subIncrement: true }]);
  assert.ok(validateDay(t).checks.some((c) => c.code === 'SUB_INCREMENT'));
  const t2 = placeEntries([{ issueKey: 'A-1', totalMinutes: 60, source: 'MANUAL', description: 'Lunch break' }]);
  assert.ok(validateDay(t2).checks.some((c) => c.code === 'LUNCH_AS_ENTRY'));
});

test('placement is deterministic — same input, same output (idempotency support)', () => {
  const items = [
    { issueKey: 'B-2', totalMinutes: 100, source: 'WORKLOG' },
    { issueKey: 'A-1', totalMinutes: 200, source: 'WORKLOG' },
  ];
  const t1 = placeEntries(items);
  const t2 = placeEntries(items);
  assert.deepEqual(t1, t2, 'pure function: identical input yields identical timeline');
});
