'use strict';
/**
 * Late-worklog sweep logic (Sections 6.2/6.3). Pure functions — unit-tested
 * without network or database.
 *
 * The /rest/api/3/worklog/updated endpoint is SITE-WIDE: it returns worklogs
 * from all users visible on the site. Author filtering is therefore applied
 * here, after /worklog/list hydration, and is mandatory.
 *
 * Deletion handling is an addition beyond the printed design: the doc lists
 * only /worklog/updated, but a deleted worklog changes a processed day just
 * as much, so /worklog/deleted is swept too (reported as a doc difference).
 */

const { istDateString, parseJiraTimestamp } = require('./ist-time');

/**
 * Classify hydrated worklogs (from POST /worklog/list) against what was
 * previously processed.
 *
 * @param worklogs  raw worklog objects from /worklog/list
 * @param opts.userAccountId  keep only this author's worklogs
 * @param opts.processed  Map/object: worklogId -> { timeSpentSeconds, updatedMs }
 *                        mirroring jira_worklog_processed
 * @param opts.lookbackFrom  'YYYY-MM-DD' — earliest IST work date in window
 * @param opts.lookbackTo    'YYYY-MM-DD' — latest IST work date in window
 * @returns rows: [{ worklogId, issueId, workDate, timeSpentSeconds, updatedMs,
 *                  changeType: 'NEW'|'CHANGED' }]
 */
function classifyUpdatedWorklogs(worklogs, { userAccountId, processed, lookbackFrom, lookbackTo }) {
  const rows = [];
  const lookup = processed instanceof Map ? processed : new Map(Object.entries(processed || {}));
  for (const worklog of worklogs || []) {
    if (!worklog.author || worklog.author.accountId !== userAccountId) continue; // site-wide sweep!
    const workDate = istDateString(worklog.started);
    if (lookbackFrom && workDate < lookbackFrom) continue;
    if (lookbackTo && workDate > lookbackTo) continue;
    const id = String(worklog.id);
    const updatedMs = parseJiraTimestamp(worklog.updated).getTime();
    const seen = lookup.get(id);
    if (!seen) {
      rows.push({ worklogId: id, issueId: String(worklog.issueId || ''), workDate, timeSpentSeconds: worklog.timeSpentSeconds, updatedMs, changeType: 'NEW' });
    } else if (seen.timeSpentSeconds !== worklog.timeSpentSeconds || Number(seen.updatedMs) !== updatedMs) {
      rows.push({ worklogId: id, issueId: String(worklog.issueId || ''), workDate, timeSpentSeconds: worklog.timeSpentSeconds, updatedMs, changeType: 'CHANGED' });
    }
  }
  return rows;
}

/**
 * Classify deleted worklog ids. Only ids previously processed for this user
 * matter — anything else was never part of a timesheet.
 *
 * @param deletedEntries  [{ worklogId, updatedTime }] from /worklog/deleted
 * @param processed  Map/object as above; values must carry workDate for reporting
 */
function classifyDeletedWorklogs(deletedEntries, processed) {
  const lookup = processed instanceof Map ? processed : new Map(Object.entries(processed || {}));
  const rows = [];
  for (const entry of deletedEntries || []) {
    const id = String(entry.worklogId);
    const seen = lookup.get(id);
    if (!seen) continue;
    rows.push({
      worklogId: id,
      workDate: seen.workDate || null,
      updatedMs: entry.updatedTime,
      changeType: 'DELETED',
    });
  }
  return rows;
}

/**
 * Group sweep rows by work date for the discrepancy decision (Section 6.3):
 * not-yet-entered days get refreshed drafts; already-entered days produce
 * user notifications only.
 */
function groupByWorkDate(rows) {
  const byDate = new Map();
  for (const row of rows) {
    if (!row.workDate) continue;
    if (!byDate.has(row.workDate)) byDate.set(row.workDate, []);
    byDate.get(row.workDate).push(row);
  }
  return byDate;
}

module.exports = { classifyUpdatedWorklogs, classifyDeletedWorklogs, groupByWorkDate };
