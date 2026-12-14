'use strict';
/**
 * Status-based time source (user-directed change request, approved plan).
 * Builds the set of issues "worked on" a given IST date from status history
 * and the user's own comments — never from timestamps of activity, and never
 * used to infer durations.
 *
 * Verified facts this module relies on (probed live on sixdee.atlassian.net,
 * 2026-12-14):
 *   - `status WAS "x" ON "date"` is valid and means "held that value at any
 *     point during that calendar day" (New->Define discriminator test).
 *   - `assignee WAS currentUser() ON "date"` is valid and differs from
 *     current-assignee results on historical dates.
 *   - JQL date literals evaluate in the querying user's Jira profile
 *     timezone (near-midnight range probe). Profile here: Asia/Calcutta,
 *     the legacy alias of Asia/Kolkata — same UTC+05:30.
 *   - Native JQL cannot search by comment author; candidates are scanned
 *     client-side instead.
 *
 * Every candidate is re-verified against exact changelog timestamps in
 * Asia/Kolkata, so even if the profile timezone were wrong the effect is
 * bounded and visible — never silently wrong.
 */

const { parseJiraTimestamp, istDateString, istEpochMs } = require('./ist-time');
const { adfDocToText, addDays } = require('./jira-client');

const IST_ZONE_ALIASES = new Set(['Asia/Kolkata', 'Asia/Calcutta']);

/** True when the profile timezone is effectively IST. */
function isIstProfile(timeZone) {
  return IST_ZONE_ALIASES.has(timeZone);
}

/**
 * Combined status-history JQL for one date — one query for all rules.
 * Rules: [{ issueType, statusName, projectKey|null }].
 */
function buildStatusJql(rules, dateStr) {
  const clauses = rules.map((r) => {
    let clause = `(issuetype = "${r.issueType}" AND status WAS "${r.statusName}" ON "${dateStr}")`;
    if (r.projectKey) clause = `(project = "${r.projectKey}" AND ${clause})`;
    return clause;
  });
  return `assignee WAS currentUser() ON "${dateStr}" AND (${clauses.join(' OR ')})`;
}

/**
 * Candidate JQL for the comment scan. Widened by one day on each side;
 * exact IST filtering happens client-side. watcher = currentUser() is the
 * autowatch proxy that catches comment-only issues (default Jira behaviour).
 */
function buildCommentCandidateJql(dateStr) {
  const from = addDays(dateStr, -1);
  const to = addDays(dateStr, 1);
  return `(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND updated >= "${from}" AND updated <= "${to}"`;
}

/**
 * Reconstruct the timeline of one issue field (status, assignee, …) from
 * changelog entries. Returns [{ fromMs, toMs|null, value }] covering
 * [issue creation, now]. `currentValue` is used when the field never
 * transitioned. Values are the raw item.from/to (accountIds for user
 * fields) with display fallbacks in valueString.
 */
function fieldTimeline(changelogEntries, field, createdMs, currentValue) {
  const transitions = [];
  const sorted = [...changelogEntries].sort(
    (a, b) => parseJiraTimestamp(a.created) - parseJiraTimestamp(b.created),
  );
  for (const entry of sorted) {
    for (const item of entry.items || []) {
      if (item.field !== field) continue;
      // NOTE: for status items Jira puts internal IDs in from/to and the
      // human-readable names in fromString/toString — prefer the string
      // forms, or exact re-verification silently matches nothing (caught
      // by the first live comparison, 2026-12-14). For user fields the
      // string form is the display name, which the assignee check accepts
      // as a fallback.
      transitions.push({
        ms: parseJiraTimestamp(entry.created).getTime(),
        from: item.fromString ?? item.from ?? null,
        to: item.toString ?? item.to ?? null,
      });
    }
  }
  if (!transitions.length) {
    return [{ fromMs: createdMs, toMs: null, value: currentValue }];
  }
  const intervals = [{ fromMs: createdMs, toMs: transitions[0].ms, value: transitions[0].from }];
  transitions.forEach((t, i) => {
    intervals.push({
      fromMs: t.ms,
      toMs: i + 1 < transitions.length ? transitions[i + 1].ms : null,
      value: t.to,
    });
  });
  return intervals;
}

/** Distinct values whose intervals overlap [dayStartMs, dayEndMs). */
function valuesHeldDuring(intervals, dayStartMs, dayEndMs) {
  const held = new Set();
  for (const iv of intervals) {
    const overlaps = iv.fromMs < dayEndMs && (iv.toMs === null || iv.toMs > dayStartMs);
    if (overlaps && iv.value !== null && iv.value !== undefined) held.add(String(iv.value));
  }
  return held;
}

/**
 * Consecutive IST calendar days in `statusName` up to and including the
 * work date, measured from the entry instant of the latest matching
 * interval overlapping that day. Null when the status wasn't held.
 */
function daysInStatusOnDate(statusIntervals, statusName, dayStartMs, dayEndMs, dateStr) {
  const matching = statusIntervals.filter(
    (iv) => String(iv.value) === statusName && iv.fromMs < dayEndMs && (iv.toMs === null || iv.toMs > dayStartMs),
  );
  if (!matching.length) return null;
  const latest = matching[matching.length - 1];
  const entryIstDate = istDateString(new Date(latest.fromMs));
  // calendar-day difference between entry date and work date, inclusive
  const entryDayUtc = Date.parse(`${entryIstDate}T00:00:00Z`);
  const workDayUtc = Date.parse(`${dateStr}T00:00:00Z`);
  return Math.round((workDayUtc - entryDayUtc) / 86400000) + 1;
}

/** Sort key: project key alphabetically, then numeric issue number. */
function compareIssueKeys(a, b) {
  const [pa, na] = a.split('-');
  const [pb, nb] = b.split('-');
  if (pa !== pb) return pa < pb ? -1 : 1;
  return Number(na) - Number(nb);
}

/**
 * First line of the user's own comment created on the IST date, if any.
 * Comment bodies are never stored — the first line is the suggested
 * description and nothing more leaves this function.
 */
function firstCommentLineOnDate(comments, accountId, dateStr) {
  const mine = (comments || [])
    .filter((c) => c.author && c.author.accountId === accountId && istDateString(c.created) === dateStr)
    .sort((a, b) => parseJiraTimestamp(a.created) - parseJiraTimestamp(b.created));
  if (!mine.length) return null;
  const text = adfDocToText(mine[0].body);
  const firstLine = text.split('\n').map((s) => s.trim()).filter(Boolean)[0];
  return firstLine || null;
}

/**
 * Assemble the worked-on candidates for one IST date.
 *
 * @param client  jira client (createClient)
 * @param dateStr 'YYYY-MM-DD' (IST)
 * @param opts.rules      active status rules
 * @param opts.accountId  the user's accountId
 * @param opts.displayName  the user's display name (assignee changelog fallback)
 * @param opts.fetchImpl  passthrough for tests (client already injectable)
 */
async function getCandidatesForDate(client, dateStr, { rules, accountId, displayName }) {
  const dayStartMs = istEpochMs(dateStr, 0, 0);
  const dayEndMs = istEpochMs(addDays(dateStr, 1), 0, 0);
  const fields = ['summary', 'project', 'issuetype', 'status', 'parent', 'updated', 'created', 'assignee', 'reporter'];

  // 1. status-history matches
  const statusIssues = await client.searchJql(buildStatusJql(rules, dateStr), fields);
  // 2. comment-scan candidates (union; status matches are scanned too)
  const commentCandidates = await client.searchJql(buildCommentCandidateJql(dateStr), fields);

  const union = new Map();
  for (const issue of [...statusIssues, ...commentCandidates]) union.set(issue.key, issue);
  const statusKeys = new Set(statusIssues.map((i) => i.key));

  const rows = [];
  for (const issue of union.values()) {
    const f = issue.fields || {};
    const issueType = (f.issuetype && f.issuetype.name) || '';
    const projectKey = (f.project && f.project.key) || '';
    const createdMs = parseJiraTimestamp(f.created || issue.created || new Date()).getTime();

    const [changelog, comments] = await Promise.all([
      client.getIssueChangelog(issue.key),
      client.getIssueComments(issue.key),
    ]);

    // exact IST re-verification of the server-side WAS match
    const statusIntervals = fieldTimeline(changelog, 'status', createdMs, (f.status && f.status.name) || null);
    const assigneeIntervals = fieldTimeline(
      changelog, 'assignee', createdMs,
      (f.assignee && (f.assignee.accountId || f.assignee.displayName)) || null,
    );
    const statusesOnDay = valuesHeldDuring(statusIntervals, dayStartMs, dayEndMs);
    const assigneesOnDay = valuesHeldDuring(assigneeIntervals, dayStartMs, dayEndMs);
    const wasAssigned = assigneesOnDay.has(accountId) || (displayName && assigneesOnDay.has(displayName));

    // which rule (if any) this issue matches, verified in exact IST
    let matchedRule = null;
    if (statusKeys.has(issue.key)) {
      for (const rule of rules) {
        if (rule.projectKey && rule.projectKey !== projectKey) continue;
        if (rule.issueType !== issueType) continue;
        if (statusesOnDay.has(rule.statusName)) { matchedRule = rule; break; }
      }
    }

    const commentLine = firstCommentLineOnDate(comments, accountId, dateStr);
    const commentedToday = commentLine !== null;
    const transitionedToday = changelog.some((entry) => {
      const ms = parseJiraTimestamp(entry.created).getTime();
      return ms >= dayStartMs && ms < dayEndMs && (entry.items || []).some((it) => it.field === 'status');
    });
    const updatedToday = changelog.some((entry) => {
      const ms = parseJiraTimestamp(entry.created).getTime();
      return ms >= dayStartMs && ms < dayEndMs;
    }) || commentedToday;

    const isStatusMatch = matchedRule !== null;
    // A comment-only issue only counts if the user actually commented that day.
    if (!isStatusMatch && !commentedToday) continue;
    // The server-side WAS assignee clause is re-verified in exact IST for
    // status matches; comment-only issues count on the comment's own date.
    if (isStatusMatch && !wasAssigned) continue;
    // Drop server-side false positives (profile-tz edges): a status-match
    // candidate must hold the rule status in exact IST — matchedRule is
    // already null in that case, which the checks above handle.

    rows.push({
      issueKey: issue.key,
      projectKey,
      projectName: (f.project && f.project.name) || '',
      summary: f.summary || '',
      issueType,
      currentStatus: (f.status && f.status.name) || '',
      parentKey: (f.parent && f.parent.key) || null,
      matchedRule: matchedRule ? { issueType: matchedRule.issueType, statusName: matchedRule.statusName } : null,
      daysInStatus: matchedRule
        ? daysInStatusOnDate(statusIntervals, matchedRule.statusName, dayStartMs, dayEndMs, dateStr)
        : null,
      evidence: {
        commentedToday,
        transitionedToday,
        updatedToday,
        activityToday: commentedToday || transitionedToday || updatedToday,
      },
      commentFirstLine: commentLine,
      isSubtask: issueType === 'Sub-task',
    });
  }

  // R1: when a Sub-task matches, exclude its parent issue (any type) for
  // the day and record it in evidence.
  const subtaskParents = new Map();
  for (const row of rows) {
    if (row.isSubtask && row.matchedRule && row.parentKey) subtaskParents.set(row.parentKey, row.issueKey);
  }
  const finalRows = [];
  for (const row of rows) {
    const excludingSubtask = subtaskParents.get(row.issueKey);
    if (excludingSubtask) {
      const child = rows.find((r) => r.issueKey === excludingSubtask);
      if (child) child.evidence.excludedParentKey = row.issueKey;
      continue; // parent dropped
    }
    finalRows.push(row);
  }

  finalRows.sort((a, b) => compareIssueKeys(a.issueKey, b.issueKey));
  return finalRows;
}

/** HYBRID mode resolution per day (Section: change request point 1). */
function resolveTimeSourceMode(configuredMode, worklogCount) {
  if (configuredMode === 'WORKLOG') return 'WORKLOG';
  if (configuredMode === 'STATUS') return 'STATUS';
  if (configuredMode === 'HYBRID') return worklogCount > 0 ? 'WORKLOG' : 'STATUS';
  throw new Error(`unknown time_source_mode: ${configuredMode}`);
}

module.exports = {
  IST_ZONE_ALIASES,
  isIstProfile,
  buildStatusJql,
  buildCommentCandidateJql,
  fieldTimeline,
  valuesHeldDuring,
  daysInStatusOnDate,
  compareIssueKeys,
  firstCommentLineOnDate,
  getCandidatesForDate,
  resolveTimeSourceMode,
};
