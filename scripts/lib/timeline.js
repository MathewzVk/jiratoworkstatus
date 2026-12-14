'use strict';
/**
 * Timeline construction, rounding and validation — pure logic, no I/O.
 * Implements design document Sections 3 and 9 exactly; documented
 * assumptions from Phase 1 apply (sub-increment entries keep actual
 * minutes and are flagged; entries starting inside lunch defer whole to
 * lunch end; round-half-up at exact halves).
 *
 * Times are minutes-since-midnight IST. Nothing here infers durations
 * from timestamps — callers supply totalMinutes per issue.
 */

const DAY = 24 * 60;

function hm(str) {
  const [h, m] = str.split(':').map(Number);
  return h * 60 + m;
}
function toHm(mins) {
  const h = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

const DEFAULTS = {
  dailyMinutes: 480,
  standupStart: '10:00',
  standupMinutes: 60,
  lunchStart: '14:30',
  lunchMinutes: 60,
  roundingIncrement: 15,
};

/** Round-half-up to the increment (documented Phase 1 assumption). */
function roundToIncrement(minutes, increment) {
  return Math.round(minutes / increment) * increment;
}

/**
 * 9.2 — round each issue's daily total to the nearest increment.
 * Sub-increment entries are kept at actual minutes and flagged, never
 * dropped. Returns the rounding difference the preview must surface and
 * which entry the difference is suggested against (largest remainder).
 */
function roundIssueTotals(items, increment) {
  const out = items.map((it) => {
    const rounded = roundToIncrement(it.totalMinutes, increment);
    const subIncrement = it.totalMinutes < increment;
    return {
      ...it,
      originalMinutes: it.totalMinutes,
      totalMinutes: subIncrement ? it.totalMinutes : rounded,
      roundedMinutes: rounded,
      subIncrement,
      roundingRemainder: it.totalMinutes - Math.floor(it.totalMinutes / increment) * increment,
    };
  });
  const difference = out.reduce((s, e) => s + e.totalMinutes, 0) - items.reduce((s, i) => s + i.totalMinutes, 0);
  let suggestion = null;
  if (difference !== 0) {
    const candidates = out.filter((e) => !e.subIncrement);
    if (candidates.length) {
      suggestion = candidates.reduce((a, b) => (a.roundingRemainder >= b.roundingRemainder ? a : b)).issueKey;
    }
  }
  return { items: out, difference, differenceSuggestion: difference !== 0 ? suggestion : null };
}

/**
 * 9.1 — place entries sequentially after the fixed standup, splitting any
 * entry that would cross the lunch start. Entries that would start inside
 * lunch defer whole to lunch end (documented assumption). End of day is
 * derived. `items` must already be in placement order.
 */
function placeEntries(items, settings = {}) {
  const s = { ...DEFAULTS, ...settings };
  const standupStart = hm(s.standupStart);
  const standupEnd = standupStart + s.standupMinutes;
  const lunchStart = hm(s.lunchStart);
  const lunchEnd = lunchStart + s.lunchMinutes;

  const entries = [{
    kind: 'STANDUP',
    startMin: standupStart,
    endMin: standupEnd,
    durationMinutes: s.standupMinutes,
  }];

  let cursor = standupEnd;
  for (const it of items) {
    let remaining = it.totalMinutes;
    let part = 0;
    while (remaining > 0) {
      // defer whole placement out of lunch
      if (cursor >= lunchStart && cursor < lunchEnd) cursor = lunchEnd;
      let segStart = cursor;
      // minutes available before lunch starts (or all remaining)
      const beforeLunch = segStart < lunchStart ? lunchStart - segStart : Infinity;
      const segLen = Math.min(remaining, beforeLunch);
      entries.push({
        kind: 'TASK',
        issueKey: it.issueKey,
        source: it.source,
        startMin: segStart,
        endMin: segStart + segLen,
        durationMinutes: segLen,
        splitPart: part + 1,
        isSplit: false, // fixed below
        description: it.description || null,
        subIncrement: it.subIncrement || false,
        userConfirmed: it.userConfirmed || false,
        evidence: it.evidence || null,
      });
      remaining -= segLen;
      cursor = segStart + segLen;
      part += 1;
    }
    // mark splits for the preview
    const mine = entries.filter((e) => e.issueKey === it.issueKey && e.kind === 'TASK');
    if (mine.length > 1) for (const e of mine) e.isSplit = true;
  }

  const endOfDayMin = entries[entries.length - 1].endMin;
  return {
    entries,
    endOfDayMin,
    lunch: { startMin: lunchStart, endMin: lunchEnd },
    totalMinutes: entries.reduce((sum, e) => sum + e.durationMinutes, 0),
  };
}

/** STATUS-mode even split (user decision R2): floor to the increment. */
function evenSplit(candidateCount, availableMinutes, increment) {
  if (candidateCount <= 0) return { perIssue: 0, remainder: availableMinutes, flagged: false };
  if (candidateCount > Math.floor(availableMinutes / increment)) {
    return { perIssue: 0, remainder: availableMinutes, flagged: true,
      reason: `candidates (${candidateCount}) exceed available slots (${Math.floor(availableMinutes / increment)}) at ${increment}min granularity — flagging instead of proposing 0-minute entries` };
  }
  const perIssue = Math.floor(availableMinutes / candidateCount / increment) * increment;
  return { perIssue, remainder: availableMinutes - perIssue * candidateCount, flagged: perIssue === 0 };
}

/**
 * 9.3 — validation table. `timeline` is the placeEntries result;
 * extras carry mode-specific facts. Returns checks; `status` is the
 * worst of them.
 */
function validateDay(timeline, settings = {}, extras = {}) {
  const s = { ...DEFAULTS, ...settings };
  const checks = [];
  const push = (code, severity, message) => checks.push({ code, severity, message });

  const taskTotal = timeline.entries.filter((e) => e.kind === 'TASK').reduce((sum, e) => sum + e.durationMinutes, 0);
  const grandTotal = taskTotal + s.standupMinutes;
  if (grandTotal === s.dailyMinutes) push('TOTAL_OK', 'ok', `total equals expected ${s.dailyMinutes} min`);
  else if (grandTotal < s.dailyMinutes) push('TOTAL_BELOW', 'flag', `total ${grandTotal} below expected ${s.dailyMinutes} — missing ${s.dailyMinutes - grandTotal} min; add/confirm an entry or record an override`);
  else push('TOTAL_ABOVE', 'flag', `total ${grandTotal} above expected ${s.dailyMinutes} by ${grandTotal - s.dailyMinutes} min; override reason required to proceed`);

  if (!timeline.entries.some((e) => e.kind === 'STANDUP')) push('STANDUP_MISSING', 'info', 'standup missing on an applicable day — generate automatically');

  if (timeline.entries.some((e) => e.kind === 'TASK' && /lunch/i.test(e.description || ''))) {
    push('LUNCH_AS_ENTRY', 'fix', 'lunch present as an entry — remove it');
  }

  // overlap detection on the arranged timeline
  const sorted = [...timeline.entries].sort((a, b) => a.startMin - b.startMin);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].startMin < sorted[i - 1].endMin) push('OVERLAP', 'flag', `overlapping entries at ${toHm(sorted[i].startMin)}`);
  }

  for (const e of timeline.entries) {
    if (e.subIncrement) push('SUB_INCREMENT', 'flag', `${e.issueKey}: sub-increment worklog (${e.durationMinutes} min) — resolve manually`);
  }
  if (extras.unmappedProjects && extras.unmappedProjects.length) {
    push('UNMAPPED_PROJECT', 'block', `no Workstatus mapping for: ${extras.unmappedProjects.join(', ')} — NEEDS_INPUT`);
  }
  if (extras.duplicatesSkipped) {
    push('DUPLICATE_SKIPPED', 'info', 'duplicate entry for the same day skipped');
  }
  if (timeline.entries.some((e) => e.source === 'SUGGESTED' && !e.userConfirmed)) {
    push('UNCONFIRMED_SUGGESTED', 'block', 'estimated (unconfirmed) durations present — approval blocked until confirmed');
  }
  if (!timeline.entries.some((e) => e.kind === 'TASK')) {
    push('NO_ACTIVITY', 'block', 'no Jira activity — incomplete draft, user input required');
  }
  const worst = checks.some((c) => c.severity === 'block') ? 'BLOCKED'
    : checks.some((c) => c.severity === 'flag' || c.severity === 'fix') ? 'FLAGGED' : 'READY';
  return { checks, status: worst, grandTotal };
}

module.exports = { DEFAULTS, hm, toHm, roundToIncrement, roundIssueTotals, placeEntries, evenSplit, validateDay, DAY };
