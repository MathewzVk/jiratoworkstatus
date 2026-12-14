'use strict';
/**
 * Draft creation for the "No Jira activity" validation outcome
 * (Section 9.3): create an incomplete draft and ask the user for input.
 *
 * Idempotent by construction: the (user_id, work_date) unique constraint is
 * the guard. The audit row is written inside the same statement and only
 * when the insert actually happened (the CTE is empty on conflict), so
 * re-running never duplicates the draft or the audit event.
 */

const { runSql, runSqlScript, sqlLiteral } = require('./pg');

function buildNeedsInputDraftSql({ userId, workDate, expectedMinutes }) {
  return `WITH ins AS (
  INSERT INTO daily_timesheet (user_id, work_date, expected_minutes, status)
  VALUES (${Number(userId)}, ${sqlLiteral(workDate)}, ${Number(expectedMinutes)}, 'NEEDS_INPUT')
  ON CONFLICT (user_id, work_date) DO NOTHING
  RETURNING id, user_id
)
INSERT INTO audit_log (user_id, event_type, entity_type, entity_id, details)
SELECT user_id, 'GENERATED', 'daily_timesheet', id,
       jsonb_build_object('reason', 'NO_JIRA_ACTIVITY', 'work_date', ${sqlLiteral(workDate)})
FROM ins;
`;
}

/**
 * Create the NEEDS_INPUT draft if none exists for the date.
 * Returns { ok, created } — created=false means a row already existed
 * (in any status) and nothing was touched.
 */
function ensureNeedsInputDraft({ userId, workDate, expectedMinutes }) {
  const probe = runSql(
    `SELECT 1 FROM daily_timesheet WHERE user_id = ${Number(userId)} AND work_date = ${sqlLiteral(workDate)}`,
  );
  if (!probe.ok) return { ok: false, error: probe.stderr };
  if (probe.stdout === '1') return { ok: true, created: false };

  const result = runSqlScript(buildNeedsInputDraftSql({ userId, workDate, expectedMinutes }));
  if (!result.ok) return { ok: false, error: result.stderr };
  return { ok: true, created: true };
}

module.exports = { buildNeedsInputDraftSql, ensureNeedsInputDraft };
