# Runbook

Day-to-day operation and what to do when something happens. Section numbers
refer to the design document v2.1.

## Normal day

1. 19:00 IST — the worker health check runs (from Phase 6; skipped in
   preview-only mode).
2. 19:30 IST — n8n builds the draft and emails you the preview link.
3. You open the form, review each entry (project, task, times, duration,
   source), and **approve / edit / reject**.
4. Only after approval does anything touch Workstatus (from Phase 6). In
   preview-only mode (Phase 5) the flow stops after approval.
5. Completion report email. Done.

No response from you → reminders after 30 minutes and 2 hours → the draft
stays on the pending-days list and expires after 7 days (`EXPIRED`); it can
be reopened through back-fill (Section 10).

## Situations and actions

### Holidays and leave

Nothing to do: dates in `working_calendar` end the run as `SKIPPED` — no
draft, no standup, nothing entered (AC8). Maintain dates via
`config/calendar.csv` + `node scripts/import-calendar.js`.

### Draft is NEEDS_INPUT

Open the preview — it names the cause (Section 7.3, 9.3):

- *Unmapped Jira project* → add the mapping (documentation/mapping.md), then
  re-run the day through back-fill.
- *Unconfirmed suggested duration* → confirm or correct it in the form;
  approval is blocked until you do.
- *Total differs from expected* → fix entries, or approve with an override
  reason (Half-day / Leave / Partial day / Other + note). The reason is
  stored on the timesheet and audited (Section 9.4).

### Approving a day with a different total (override)

Only possible by picking an override reason in the approval form. Without a
reason the worker is never called (Section 9.4). The override is written to
the audit log.

### Back-fill a past date

Trigger the workflow manually with the date. Any past date is accepted
(Section 8, step 1). The same rules apply: preview → approval → entry.

### Late-entered Jira worklogs (AC10)

The sweep looks back `lookback_days` (default 7). If the day is not yet
entered, its draft is refreshed. If the day was already entered, **nothing
changes automatically** — you get a discrepancy notice with the affected
date and the difference, and you decide.

### Jira is down or the token failed

- API errors: retried 3 times (30 s / 2 min / 10 min backoff), then you're
  notified (Section 14).
- HTTP 429: waits for `Retry-After` automatically.
- Authentication failure: no retry — check/rotate the token and update the
  n8n credential.

### No draft by 20:00 on a working day

You get a "daily run did not complete" notification (Section 16). Check in
order: machine was on/awake → `docker compose ps` → n8n executions list →
the error workflow's message.

### (Phase 6) Workstatus session expired

The worker pauses and sends nothing. Log in manually in the automation
Chrome window; the worker confirms the login and resumes (Section 11.3).
MFA/CAPTCHA are never bypassed — they're yours to complete.

### (Phase 6) Something looks wrong in Workstatus

The worker is designed to **stop rather than guess**: missing field,
unexpected existing entries, a save that didn't confirm — all produce a
screenshot in `playwright-worker/screenshots/` plus a notification, and no
further writes (Sections 11.5, 14). Inspect before re-running; already
verified entries are kept and only the failed entry is retried (AC7).

### (Phase 6) A day must be re-run

Safe by design: the database rejects duplicate idempotency keys, and the
pre-flight read matches existing Workstatus entries and marks them
`SKIPPED_DUPLICATE` — re-running an approved day creates zero duplicates
(AC4, Sections 11.5, 12.3).

## Weekly

Review the weekly summary: days in `PARTIALLY_ENTERED`, `FAILED` or pending
(Section 16). Check screenshots older than 30 days were swept.

## Useful queries

```bash
docker compose exec -T postgres psql -U jwa -d timesheet
```

```sql
-- pending/unresolved days
SELECT work_date, status, total_minutes, expected_minutes
FROM daily_timesheet
WHERE status IN ('NEEDS_INPUT','READY_FOR_APPROVAL','PARTIALLY_ENTERED','FAILED')
ORDER BY work_date DESC;

-- audit trail for one day
SELECT event_type, details, created_at
FROM audit_log
WHERE entity_type = 'daily_timesheet'
  AND entity_id = (SELECT id FROM daily_timesheet WHERE work_date = '2026-12-11' AND user_id = 1)
ORDER BY created_at;
```
